"""Tasks, reminder settings, event titles and importing a plan, with no Home Assistant."""

from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta, timezone

import pytest

from custom_components.tankkeeper.domain import Collection, InvalidInputError, Record
from custom_components.tankkeeper.plan import (
    PlanEvent,
    PlanUpdate,
    Reminders,
    Series,
    Slot,
    Task,
    TaskDose,
    TaskEdit,
    TaskNotOpenError,
    TaskStatus,
    Weekday,
    action_for,
    add_summary,
    change_summary,
    dose_for,
    followers_targets,
    format_time,
    import_tasks,
    is_dose,
    parse_action,
    parse_summary,
    parse_time,
    parse_title,
    parse_todo_description,
    remove_summary,
    roll_forward,
    roll_summary,
    series_shift_targets,
    shift_series,
    slot_for,
    sort_tasks,
    split_tasks,
    summary_for,
    tasks_due,
    tasks_open_on,
    title_for,
    todo_description,
)

DAY = date(2026, 11, 26)
NOW = datetime(2026, 11, 26, 9, 30, tzinfo=UTC)
PRODUCTS = ["Bio-CO2", "Plants Green"]
# Products as the owner names them, with the brand first. Dose tasks often leave the brand off.
BRANDED = {"co2": "ARKA Bio-CO2", "green": "ARKA Plants Green", "boost": "AquaCare Bio Boost"}


def _task(
    task_id: str = "t1",
    *,
    day: date = DAY,
    slot: Slot = Slot.TASK,
    text: str = "Water change 25%",
    status: TaskStatus = TaskStatus.OPEN,
    note: str = "",
    done_at: str | None = None,
) -> Task:
    return Task(id=task_id, day=day, slot=slot, text=text, status=status, note=note, done_at=done_at)


def test_reminders_default_to_todays_times_and_no_devices() -> None:
    reminders = Reminders.from_json(None)

    assert reminders == Reminders(notify=(), task_time=time(9), dose_time=time(12), resend_time=time(21))
    assert reminders.slot_time(Slot.TASK) == time(9)
    assert reminders.slot_time(Slot.DOSE) == time(12)


def test_reminders_round_trip_through_storage() -> None:
    reminders = Reminders(
        notify=("mobile_app_phone", "mobile_app_tablet"),
        task_time=time(8, 15),
        dose_time=time(13),
        resend_time=time(20, 45),
        status_notify=("mobile_app_tablet",),
    )

    stored = reminders.to_json()

    assert stored == {
        "notify": ["mobile_app_phone", "mobile_app_tablet"],
        "task_time": "08:15",
        "dose_time": "13:00",
        "resend_time": "20:45",
        "status_notify": ["mobile_app_tablet"],
    }
    assert Reminders.from_json(stored) == reminders


def test_reminders_fill_missing_fields_with_defaults() -> None:
    assert Reminders.from_json({"notify": ["mobile_app_phone"]}) == Reminders(notify=("mobile_app_phone",))


@pytest.mark.parametrize(
    ("value", "expected"),
    [("09:00", time(9)), ("9:05", time(9, 5)), ("21:30:00", time(21, 30)), (" 07:45 ", time(7, 45))],
)
def test_parse_time_reads_hours_and_minutes(value: str, expected: time) -> None:
    assert parse_time(value) == expected


@pytest.mark.parametrize("value", ["", "9", "24:00", "12:60", "12:00:30", "noon", "12-00", "12:00:00:00"])
def test_parse_time_rejects_anything_else(value: str) -> None:
    with pytest.raises(ValueError, match="HH:MM"):
        parse_time(value)


def test_format_time_is_hours_and_minutes() -> None:
    assert format_time(time(7, 5)) == "07:05"


def test_task_round_trips_through_its_record() -> None:
    task = _task(status=TaskStatus.SKIP, note="Away", done_at="2026-11-26T09:30:00+00:00", slot=Slot.DOSE)

    record = task.to_record()

    assert record == {
        "date": "2026-11-26",
        "slot": "dose",
        "text": "Water change 25%",
        "state": "skip",
        "note": "Away",
        "done_at": "2026-11-26T09:30:00+00:00",
    }
    assert Task.from_record("t1", record) == task


def test_only_a_pinned_task_stores_its_pin() -> None:
    pinned = replace(_task(), pinned=True)

    assert "pinned" not in _task().to_record()
    assert pinned.to_record()["pinned"] is True
    assert Task.from_record("t1", pinned.to_record()) == pinned


def test_edit_pins_and_unpins() -> None:
    pinned = _task().edit(now=NOW, pinned=True)

    assert pinned.pinned
    assert pinned.edit(now=NOW, text="Water change 30%").pinned
    assert not pinned.edit(now=NOW, pinned=False).pinned


def test_finish_records_the_state_note_and_time() -> None:
    done = _task().finish(TaskStatus.COMPLETE, "Used RO water", NOW)

    assert (done.status, done.note, done.done_at) == (TaskStatus.COMPLETE, "Used RO water", NOW.isoformat())


def test_finish_without_a_note_keeps_the_old_note() -> None:
    done = _task(note="Check the filter too").finish(TaskStatus.SKIP, None, NOW)

    assert done.note == "Check the filter too"


def test_finish_needs_an_open_task() -> None:
    done = _task(status=TaskStatus.COMPLETE)

    with pytest.raises(TaskNotOpenError, match="already complete"):
        done.finish(TaskStatus.SKIP, None, NOW)


def test_finish_needs_complete_or_skip() -> None:
    with pytest.raises(ValueError, match="complete or skip"):
        _task().finish(TaskStatus.OPEN, None, NOW)


def test_reopen_clears_the_done_time() -> None:
    task = _task(status=TaskStatus.SKIP, note="Away", done_at=NOW.isoformat())

    assert task.reopen() == _task(note="Away")


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (TaskStatus.OPEN, "Water change 25%"),
        (TaskStatus.COMPLETE, "Complete: Water change 25%"),
        (TaskStatus.SKIP, "Skip: Water change 25%"),
    ],
)
def test_summary_shows_the_state_like_todays_calendar(status: TaskStatus, expected: str) -> None:
    assert summary_for(_task(status=status)) == expected


@pytest.mark.parametrize(
    ("summary", "expected"),
    [
        ("Water change", (TaskStatus.OPEN, "Water change")),
        ("To do: Water change", (TaskStatus.OPEN, "Water change")),
        ("complete:  Water change ", (TaskStatus.COMPLETE, "Water change")),
        ("Skip: Water change", (TaskStatus.SKIP, "Water change")),
        ("SKIP:Water change", (TaskStatus.SKIP, "Water change")),
        ("Skipping the water change", (TaskStatus.OPEN, "Skipping the water change")),
    ],
)
def test_parse_summary_reads_the_state_prefix(summary: str, expected: tuple[TaskStatus, str]) -> None:
    assert parse_summary(summary) == expected


def test_a_pinned_title_starts_with_a_pin_and_its_summary_has_none() -> None:
    task = replace(_task(status=TaskStatus.COMPLETE), pinned=True)

    assert title_for(task) == "📌 Complete: Water change 25%"
    assert title_for(replace(task, pinned=False)) == summary_for(task) == "Complete: Water change 25%"


@pytest.mark.parametrize(
    ("summary", "expected"),
    [
        ("Water change", (TaskStatus.OPEN, False, "Water change")),
        ("📌 Water change", (TaskStatus.OPEN, True, "Water change")),
        ("📌Skip: Water change", (TaskStatus.SKIP, True, "Water change")),
        ("Complete: 📌 Water change", (TaskStatus.COMPLETE, True, "Water change")),
        ("Water change 📌", (TaskStatus.OPEN, False, "Water change 📌")),
        ("📌\N{VARIATION SELECTOR-16} Complete: Water change", (TaskStatus.COMPLETE, True, "Water change")),
    ],
)
def test_parse_title_reads_the_state_and_pin(summary: str, expected: tuple[TaskStatus, bool, str]) -> None:
    assert parse_title(summary) == expected


def test_split_tasks_splits_on_comma_space() -> None:
    assert split_tasks(" Bio-CO2 1.5 ml, Plants Green 2 ml,  , Trim plants ") == [
        "Bio-CO2 1.5 ml",
        "Plants Green 2 ml",
        "Trim plants",
    ]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Bio-CO2 1.5 ml", True),
        ("plants green 2 ml", True),
        ("Plants Green 10 ml", True),
        ("Plants Green ml", False),
        ("Plants Green 2 ml daily", False),
        ("Water change 25%", False),
        ("Bio-CO2", False),
    ],
)
def test_is_dose_matches_a_product_and_amount(text: str, expected: bool) -> None:
    assert is_dose(text, PRODUCTS) is expected


def test_is_dose_escapes_product_names() -> None:
    assert not is_dose("BioXCO2 1 ml", ["Bio.CO2"])
    assert is_dose("Bio.CO2 1 ml", ["Bio.CO2"])


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("ARKA Bio-CO2 3.6 ml", TaskDose(product_id="co2", amount_ml=3.6)),
        ("Bio-CO2 3.6 ml", TaskDose(product_id="co2", amount_ml=3.6)),
        ("plants green 9 ml", TaskDose(product_id="green", amount_ml=9)),
        ("Bio Boost 45ml", TaskDose(product_id="boost", amount_ml=45)),
        ("Bio-CO2 0 ml", None),
        ("Bio-CO2 1..5 ml", None),
        ("CO2 3.6 ml", None),
        ("Green Bio-CO2 3.6 ml", None),
        ("Bio-CO2 3.6 ml daily", None),
        ("Trim plants", None),
    ],
)
def test_dose_for_names_a_product_by_its_whole_name_or_without_its_brand(text: str, expected: TaskDose | None) -> None:
    assert dose_for(text, BRANDED) == expected


def test_dose_for_prefers_the_whole_name_and_refuses_two_products() -> None:
    products = {"short": "Bio-CO2", "long": "ARKA Bio-CO2", "other": "Easy Bio-CO2"}

    assert dose_for("Bio-CO2 1 ml", products) == TaskDose(product_id="short", amount_ml=1)
    assert dose_for("Bio-CO2 1 ml", {"long": "ARKA Bio-CO2", "other": "Easy Bio-CO2"}) is None


def test_is_dose_counts_a_product_without_its_brand() -> None:
    assert is_dose("Bio-CO2 3.6 ml", BRANDED.values())
    assert slot_for("Plants Green 9 ml", BRANDED.values()) is Slot.DOSE


def test_slot_for_puts_doses_in_the_dose_slot() -> None:
    assert slot_for("Bio-CO2 1.5 ml", PRODUCTS) is Slot.DOSE
    assert slot_for("Trim plants", PRODUCTS) is Slot.TASK
    assert slot_for("Bio-CO2 1.5 ml", []) is Slot.TASK


def test_due_tasks_are_open_tasks_for_the_day_and_slot() -> None:
    tasks = [
        _task("a"),
        _task("b", slot=Slot.DOSE),
        _task("c", status=TaskStatus.COMPLETE),
        _task("d", day=date(2026, 11, 25)),
    ]

    assert [task.id for task in tasks_due(tasks, DAY, Slot.TASK)] == ["a"]
    assert [task.id for task in tasks_due(tasks, DAY, Slot.DOSE)] == ["b"]
    assert [task.id for task in tasks_open_on(tasks, DAY, Reminders())] == ["a", "b"]


def test_open_tasks_follow_the_plan_order() -> None:
    reminders = Reminders(dose_time=time(8))
    tasks = [_task("b", text="B"), _task("a", text="A"), _task("dose", slot=Slot.DOSE)]

    assert [task.id for task in tasks_open_on(tasks, DAY, reminders)] == ["dose", "a", "b"]


def _co2(start: date = date(2026, 11, 20), every_days: int = 2) -> Series:
    return Series(id="co2", start=start, slot=Slot.DOSE, text="Bio-CO2 3.6 ml", every_days=every_days)


def _weekly(weekdays: tuple[Weekday, ...] = (Weekday.SAT,), until: date | None = None) -> Series:
    return Series(id="test", start=date(2026, 11, 7), slot=Slot.TASK, text="Full test", weekdays=weekdays, until=until)


def test_late_tasks_roll_forward_to_today_and_keep_the_day_they_were_due() -> None:
    late = _task("late", day=date(2026, 11, 24), text="Full test")
    tasks = [late, _task("done", day=date(2026, 11, 24), status=TaskStatus.COMPLETE), _task("today", text="B")]

    assert roll_forward(tasks, {}, DAY, NOW) == [replace(late, day=DAY, due=date(2026, 11, 24))]


def test_a_rolled_task_keeps_its_first_due_day_as_it_rolls_again() -> None:
    rolled = replace(_task("late", day=date(2026, 11, 25)), due=date(2026, 11, 20))

    assert roll_forward([rolled], {}, DAY, NOW) == [replace(rolled, day=DAY)]


def test_a_late_task_is_missed_once_its_series_comes_round_again() -> None:
    series = _co2()
    late = series.occurrence(date(2026, 11, 22))
    still = replace(_weekly().occurrence(date(2026, 11, 21)), id="test@2026-11-21")

    changed = roll_forward([late, still], {"co2": series, "test": _weekly()}, DAY, NOW)

    assert changed == [
        replace(still, day=DAY, due=date(2026, 11, 21)),
        replace(late, status=TaskStatus.MISSED, done_at=NOW.isoformat()),
    ]


def test_a_late_task_is_missed_when_the_same_task_is_planned_today() -> None:
    late = _task("late", day=date(2026, 11, 25), text="Test  ammonia")
    twice = [_task("first", day=date(2026, 11, 24), text="Trim"), _task("second", day=date(2026, 11, 25), text="Trim")]
    tasks = [late, _task("today", text="test ammonia"), *twice]

    changed = {task.id: task.status for task in roll_forward(tasks, {}, DAY, NOW)}

    assert changed == {"late": TaskStatus.MISSED, "first": TaskStatus.OPEN, "second": TaskStatus.MISSED}


def test_a_skipped_task_today_does_not_make_a_late_one_missed() -> None:
    late = _task("late", day=date(2026, 11, 25))
    skipped = _task("today", status=TaskStatus.SKIP)

    assert [task.status for task in roll_forward([late, skipped], {}, DAY, NOW)] == [TaskStatus.OPEN]


def test_a_late_test_is_complete_from_the_first_tank_test_since_it_was_due() -> None:
    late = _task("late", day=date(2026, 11, 24), text="Full test")
    first, later = datetime(2026, 11, 25, 9, tzinfo=UTC), datetime(2026, 11, 25, 18, tzinfo=UTC)
    tested = [later, datetime(2026, 11, 23, 9, tzinfo=UTC), first]

    assert roll_forward([late], {}, DAY, NOW, tested) == [
        replace(late, status=TaskStatus.COMPLETE, done_at=first.isoformat())
    ]


def test_a_late_task_rolls_when_no_tank_test_counts_for_it() -> None:
    test, glass = _task("test", day=date(2026, 11, 24), text="Full test"), _task("glass", day=date(2026, 11, 24))
    tested = [datetime(2026, 11, 23, 9, tzinfo=UTC), datetime(2026, 11, 25, 9, tzinfo=UTC)]

    changed = roll_forward([test, glass], {}, DAY, NOW, tested[:1])
    assert [task.status for task in changed] == [TaskStatus.OPEN, TaskStatus.OPEN]
    assert [task.status for task in roll_forward([glass], {}, DAY, NOW, tested)] == [TaskStatus.OPEN]


def test_roll_summary_names_what_moved_and_what_was_missed() -> None:
    moved = _task("a", text="Full test")
    missed = _task("b", text="Bio-CO2 3.6 ml", status=TaskStatus.MISSED)

    assert roll_summary([moved, missed]) == "Move Full test to today; Miss Bio-CO2 3.6 ml"
    assert roll_summary([moved]) == "Move Full test to today"
    assert roll_summary([missed]) == "Miss Bio-CO2 3.6 ml"
    tested = _task("c", text="Full test", status=TaskStatus.COMPLETE)
    assert roll_summary([moved, tested]) == "Move Full test to today; Complete Full test from the tests logged"


def test_every_n_days_counts_again_from_a_late_done_day() -> None:
    series = replace(_co2(), skipped=(date(2026, 11, 26), date(2026, 12, 2)))

    moved = shift_series(series, date(2026, 11, 24), DAY)

    assert moved == replace(series, start=date(2026, 11, 28), skipped=(date(2026, 12, 2),))


def test_a_task_done_on_time_moves_nothing() -> None:
    assert shift_series(_co2(), DAY, DAY) is None
    assert shift_series(_weekly(), date(2026, 11, 28), DAY) is None


def test_every_n_days_near_its_end_skips_what_is_left() -> None:
    series = replace(_co2(start=date(2026, 11, 22), every_days=3), until=date(2026, 11, 28))

    assert shift_series(series, date(2026, 11, 25), DAY) == replace(series, skipped=(date(2026, 11, 28),))
    assert shift_series(replace(series, until=date(2026, 11, 26)), date(2026, 11, 25), DAY) is None
    assert shift_series(replace(series, until=date(2026, 11, 29)), date(2026, 11, 25), DAY) == replace(
        series, start=date(2026, 11, 29), until=date(2026, 11, 29)
    )


def test_weekly_keeps_its_day_and_drops_the_next_one_when_it_comes_too_soon() -> None:
    series = _weekly()

    assert shift_series(series, date(2026, 11, 21), date(2026, 11, 25)) == replace(
        series, skipped=(date(2026, 11, 28),)
    )
    assert shift_series(series, date(2026, 11, 21), date(2026, 11, 24)) is None


def test_weekly_on_two_days_uses_each_days_own_gap() -> None:
    series = _weekly(weekdays=(Weekday.MON, Weekday.THU))
    pair = _weekly(weekdays=(Weekday.MON, Weekday.TUE))

    assert shift_series(series, date(2026, 11, 23), date(2026, 11, 25)) == replace(
        series, skipped=(date(2026, 11, 26),)
    )
    assert shift_series(pair, date(2026, 11, 17), date(2026, 11, 22)) == replace(pair, skipped=(date(2026, 11, 23),))
    half_gap = _weekly(weekdays=(Weekday.MON, Weekday.WED))
    assert shift_series(half_gap, date(2026, 11, 23), date(2026, 11, 24)) is None
    assert shift_series(_weekly(until=date(2026, 11, 25)), date(2026, 11, 21), date(2026, 11, 25)) is None


def _targets(*records: tuple[str, Record | None]) -> list[tuple[Collection, str, Record | None]]:
    return [(Collection.TASKS, task_id, record) for task_id, record in records]


def test_completing_a_late_occurrence_moves_its_series_on() -> None:
    series = _co2()
    late = replace(series.occurrence(date(2026, 11, 24)), day=DAY, due=date(2026, 11, 24))
    done = late.edit(now=NOW, status=TaskStatus.COMPLETE).to_record()
    stored = {(Collection.SERIES, "co2"): series.to_record(), (Collection.TASKS, late.id): late.to_record()}

    targets = series_shift_targets(_targets((late.id, done)), lambda c, i: stored.get((c, i)), {}, DAY)

    assert targets == [
        *_targets((late.id, done)),
        (Collection.SERIES, "co2", replace(series, start=date(2026, 11, 28)).to_record()),
    ]


def test_only_a_task_turning_complete_moves_a_series() -> None:
    series = _co2()
    late = series.occurrence(date(2026, 11, 24))
    done = late.edit(now=NOW, status=TaskStatus.COMPLETE).to_record()
    skipped = late.edit(now=NOW, status=TaskStatus.SKIP).to_record()
    one_off = _task("one", day=date(2026, 11, 24)).edit(now=NOW, status=TaskStatus.COMPLETE).to_record()
    stored = {(Collection.SERIES, "co2"): series.to_record(), (Collection.TASKS, "was"): done}
    current = lambda c, i: stored.get((c, i))  # noqa: E731

    unchanged: list[list[tuple[Collection, str, Record | None]]] = [
        _targets((late.id, skipped)),
        _targets(("was", done)),
        _targets(("one", one_off)),
        _targets((late.id, None)),
        [(Collection.LOG, "log", {})],
        [*_targets((late.id, done)), (Collection.SERIES, "co2", None)],
        _targets((late.id, {**done, "series": "gone"})),
    ]
    for given in unchanged:
        assert series_shift_targets(given, current, {}, DAY) == given


def test_two_late_occurrences_of_one_series_shift_it_once_from_both() -> None:
    series = _weekly()
    first, second = (replace(series.occurrence(day), due=day) for day in (date(2026, 11, 14), date(2026, 11, 21)))
    stored = {(Collection.SERIES, "test"): series.to_record()}
    given = _targets(
        *((task.id, task.edit(now=NOW, status=TaskStatus.COMPLETE).to_record()) for task in (first, second))
    )

    targets = series_shift_targets(given, lambda c, i: stored.get((c, i)), {}, date(2026, 11, 25))

    assert targets[-1] == (Collection.SERIES, "test", replace(series, skipped=(date(2026, 11, 28),)).to_record())
    assert len(targets) == 3


def _water(after: str | None = "test", series_id: str = "water") -> Series:
    return Series(
        id=series_id, start=date(2026, 11, 7), slot=Slot.TASK, text="Water change", weekdays=(Weekday.SAT,), after=after
    )


def test_a_late_occurrence_done_before_today_moves_its_series_on_from_that_day() -> None:
    leader = _co2()
    follower = replace(_co2(), id="rinse", text="Rinse", after="co2")
    late = replace(leader.occurrence(date(2026, 11, 22)), day=DAY, due=date(2026, 11, 22))
    done = late.finish(TaskStatus.COMPLETE, None, datetime(2026, 11, 23, 23, 30, tzinfo=UTC)).to_record()
    series = {found.id: found.to_record() for found in (leader, follower)}
    current = lambda c, i: series.get(i)  # noqa: E731

    targets = series_shift_targets(_targets((late.id, done)), current, series, DAY, timezone(timedelta(hours=1)))

    assert targets[1:] == [
        (Collection.SERIES, found.id, replace(found, start=date(2026, 11, 26)).to_record())
        for found in (leader, follower)
    ]


def test_a_late_test_counts_a_tank_test_on_the_day_it_was_due() -> None:
    late = _task("late", day=date(2026, 11, 24), text="Full test")
    on_the_day = datetime(2026, 11, 24, 21, tzinfo=UTC)

    [done] = roll_forward([late], {}, DAY, NOW, [on_the_day])
    assert done.status is TaskStatus.COMPLETE


def test_a_repeating_task_that_follows_another_moves_on_with_it() -> None:
    leader, water, rinse = _weekly(), _water(), _water(after="water", series_id="rinse")
    late = replace(leader.occurrence(date(2026, 11, 21)), day=date(2026, 11, 25), due=date(2026, 11, 21))
    done = late.edit(now=NOW, status=TaskStatus.COMPLETE).to_record()
    series = {found.id: found.to_record() for found in (leader, water, rinse, _co2())}

    targets = series_shift_targets(_targets((late.id, done)), lambda c, i: series.get(i), series, date(2026, 11, 25))

    skip = (date(2026, 11, 28),)
    assert targets[1:] == [
        (Collection.SERIES, found.id, replace(found, skipped=skip).to_record()) for found in (leader, water, rinse)
    ]


def test_a_follower_stays_when_its_leader_does_not_move_or_the_change_sets_it() -> None:
    leader = replace(_weekly(), after="loop")
    other_day = replace(_water(series_id="sunday"), weekdays=(Weekday.SUN,))
    twice = replace(_water(series_id="twice"), weekdays=(Weekday.WED, Weekday.SAT))
    every = Series(id="every", start=date(2026, 11, 20), slot=Slot.TASK, text="Rinse", every_days=2, after="test")
    loop, same = _water(after="water", series_id="loop"), _water(series_id="named")
    chain = (leader, _water(), loop, same, other_day, twice, every)
    series = {found.id: found.to_record() for found in chain}
    current = lambda c, i: series.get(i)  # noqa: E731
    task = leader.occurrence(date(2026, 11, 21))
    on_time = _targets((task.id, task.edit(now=NOW, status=TaskStatus.COMPLETE).to_record()))
    done = replace(task, due=date(2026, 11, 21)).edit(now=NOW, status=TaskStatus.COMPLETE).to_record()
    named = [*_targets((task.id, done)), (Collection.SERIES, "named", series["named"])]

    assert series_shift_targets(on_time, current, series, date(2026, 11, 21)) == on_time
    moved = series_shift_targets(named, current, series, date(2026, 11, 25))
    assert [record_id for _, record_id, _ in moved] == [task.id, "named", "test", "water", "loop"]


def test_splitting_a_leader_moves_its_followers_to_the_new_part() -> None:
    leader, water = _weekly(), _water()
    series = {"test": leader.to_record(), "water": water.to_record(), "co2": _co2().to_record()}
    new = replace(leader, id="new", start=date(2026, 11, 28))
    split = PlanUpdate(series=(("test", leader), ("new", new)), tasks=(), summary="")
    in_place = PlanUpdate(series=(("test", leader),), tasks=(), summary="")
    with_water = PlanUpdate(series=(("test", leader), ("new", new), ("water", water)), tasks=(), summary="")

    assert followers_targets(split, series) == [replace(water, after="new")]
    assert followers_targets(in_place, series) == []
    assert followers_targets(with_water, series) == []


def test_a_repeating_task_keeps_the_task_it_follows_and_cannot_follow_itself() -> None:
    water = _water()

    assert Series.from_record("water", water.to_record()) == water
    assert "after" not in _weekly().to_record()
    with pytest.raises(InvalidInputError, match="can't follow itself"):
        _water(after="water")


def test_following_another_task_or_none_changes_how_a_task_repeats() -> None:
    assert TaskEdit(after="test").repeats
    assert TaskEdit(alone=True).repeats
    assert not TaskEdit(text="Rinse").repeats


def test_sort_tasks_orders_by_day_then_slot_time_then_text() -> None:
    reminders = Reminders(dose_time=time(8))
    tasks = [
        _task("b", text="B"),
        _task("a", text="A"),
        _task("dose", slot=Slot.DOSE),
        _task("earlier", day=date(2026, 11, 25)),
    ]

    assert [task.id for task in sort_tasks(tasks, lambda _: reminders)] == ["earlier", "dose", "a", "b"]


def test_sort_tasks_uses_each_days_slot_times() -> None:
    yesterday = date(2026, 11, 25)
    tasks = [
        _task("dose", slot=Slot.DOSE),
        _task("task"),
        _task("old dose", day=yesterday, slot=Slot.DOSE),
        _task("old task", day=yesterday),
    ]

    def reminders_on(day: date) -> Reminders:
        return Reminders(dose_time=time(8) if day == yesterday else time(10))

    assert [task.id for task in sort_tasks(tasks, reminders_on)] == ["old dose", "old task", "task", "dose"]


def test_actions_round_trip() -> None:
    assert action_for(TaskStatus.COMPLETE, "t1") == "TANKKEEPER_COMPLETE|t1"
    assert action_for(TaskStatus.SKIP, "t1") == "TANKKEEPER_SKIP|t1"
    assert parse_action("TANKKEEPER_COMPLETE|t1") == (TaskStatus.COMPLETE, "t1")
    assert parse_action("TANKKEEPER_SKIP|t1") == (TaskStatus.SKIP, "t1")


@pytest.mark.parametrize("action", ["FISH_COMPLETE|t1", "TANKKEEPER_COMPLETE|", "TANKKEEPER_OPEN|t1", "TANKKEEPER"])
def test_parse_action_ignores_other_actions(action: str) -> None:
    assert parse_action(action) is None


def test_action_for_needs_complete_or_skip() -> None:
    with pytest.raises(ValueError, match="complete or skip"):
        action_for(TaskStatus.OPEN, "t1")


def test_import_splits_events_keeps_state_and_picks_slots() -> None:
    events = [
        PlanEvent(day=DAY, summary="To do: Bio-CO2 1.5 ml, Trim plants", description="Why: growth"),
        PlanEvent(day=date(2026, 11, 25), summary="Complete: Water change 25%", description="Complete: done"),
        PlanEvent(day=date(2026, 11, 24), summary="Skip: Plants Green 2 ml", description=""),
    ]
    ids = iter(["n1", "n2", "n3", "n4"])

    imported = import_tasks([], events, PRODUCTS, lambda: next(ids))

    assert imported == [
        Task(id="n1", day=DAY, slot=Slot.DOSE, text="Bio-CO2 1.5 ml", note="Why: growth"),
        Task(id="n2", day=DAY, slot=Slot.TASK, text="Trim plants", note="Why: growth"),
        Task(
            id="n3",
            day=date(2026, 11, 25),
            slot=Slot.TASK,
            text="Water change 25%",
            status=TaskStatus.COMPLETE,
            note="Complete: done",
        ),
        Task(id="n4", day=date(2026, 11, 24), slot=Slot.DOSE, text="Plants Green 2 ml", status=TaskStatus.SKIP),
    ]


def test_import_skips_tasks_already_in_the_plan() -> None:
    existing = [_task("old", text="Trim plants", status=TaskStatus.COMPLETE)]
    events = [
        PlanEvent(day=DAY, summary="To do: trim plants, Test water", description=""),
        PlanEvent(day=DAY, summary="Test water", description=""),
    ]

    imported = import_tasks(existing, events, PRODUCTS, lambda: "new")

    assert [(task.day, task.text) for task in imported] == [(DAY, "Test water")]


def test_import_keeps_a_pin_out_of_the_text() -> None:
    existing = [_task("old", text="Trim plants")]
    events = [PlanEvent(day=DAY, summary="📌 Trim plants, Test water", description="")]

    imported = import_tasks(existing, events, PRODUCTS, lambda: "new")

    assert [(task.text, task.pinned) for task in imported] == [("Test water", True)]


def test_edit_changes_only_the_fields_given() -> None:
    task = _task(status=TaskStatus.SKIP, note="Away", done_at="earlier")

    assert task.edit(now=NOW) == task
    assert task.edit(text="Trim plants", day=date(2026, 11, 27), slot=Slot.DOSE, note="", now=NOW) == _task(
        day=date(2026, 11, 27),
        slot=Slot.DOSE,
        text="Trim plants",
        status=TaskStatus.SKIP,
        done_at="earlier",
    )


def test_edit_sets_the_done_time_when_the_state_changes() -> None:
    task = _task(status=TaskStatus.SKIP, done_at="earlier")

    assert task.edit(status=TaskStatus.SKIP, now=NOW).done_at == "earlier"
    assert task.edit(status=TaskStatus.COMPLETE, now=NOW).done_at == NOW.isoformat()
    assert task.edit(status=TaskStatus.OPEN, now=NOW).done_at is None


def test_change_summaries_name_the_task_and_day() -> None:
    assert add_summary(_task()) == "Add the task Water change 25% on 2026-11-26"
    assert change_summary(_task()) == "Change the task Water change 25% on 2026-11-26"
    pinned = replace(_task(), pinned=True)
    assert change_summary(pinned, _task()) == "Pin the task Water change 25% on 2026-11-26"
    assert change_summary(_task(), pinned) == "Unpin the task Water change 25% on 2026-11-26"
    assert (
        change_summary(replace(pinned, note="RO"), _task()) == "Change and pin the task Water change 25% on 2026-11-26"
    )
    assert remove_summary(_task()) == "Remove the task Water change 25% on 2026-11-26"


@pytest.mark.parametrize(
    ("status", "note", "expected"),
    [
        (TaskStatus.OPEN, "", None),
        (TaskStatus.OPEN, "Use RO", "Use RO"),
        (TaskStatus.COMPLETE, "Cloudy", "Cloudy"),
        (TaskStatus.SKIP, "", "Skip"),
        (TaskStatus.SKIP, "Away", "Skip: Away"),
        (TaskStatus.MISSED, "", "Missed"),
    ],
)
def test_todo_description_shows_skips(status: TaskStatus, note: str, expected: str | None) -> None:
    assert todo_description(_task(status=status, note=note)) == expected


@pytest.mark.parametrize(
    ("description", "expected"),
    [
        (None, (False, "")),
        ("Cloudy", (False, "Cloudy")),
        ("Skip", (True, "")),
        ("skip: away all day", (True, "away all day")),
        ("SKIP away", (True, "away")),
        ("Skipped the filter", (False, "Skipped the filter")),
    ],
)
def test_parse_todo_description_reads_a_skip(description: str | None, expected: tuple[bool, str]) -> None:
    assert parse_todo_description(description) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Full test", True),
        ("Test ammonia and nitrite", True),
        ("Ammonia tests", True),
        ("Water change 25%", False),
        ("Clean the contest tank", False),
    ],
)
def test_a_task_is_a_test_when_its_text_says_so(text: str, expected: bool) -> None:
    assert _task(text=text).is_test is expected
