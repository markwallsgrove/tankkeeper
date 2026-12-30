"""Hegel properties for tasks, times, event titles, actions and importing a plan."""

from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
import itertools

import hegel
from hegel import generators as gs

from custom_components.tankkeeper.domain import Collection
from custom_components.tankkeeper.plan import (
    MAX_EVERY_DAYS,
    PlanEvent,
    Series,
    Slot,
    Task,
    TaskDose,
    TaskStatus,
    Weekday,
    _weekday_gap,
    action_for,
    format_time,
    import_tasks,
    occurrence_id,
    parse_action,
    parse_occurrence_id,
    parse_summary,
    parse_time,
    parse_title,
    roll_forward,
    series_shift_targets,
    shift_series,
    split_tasks,
    summary_for,
    tasks_due,
    title_for,
)

DAY = date(2026, 11, 26)
NOW = datetime(2026, 11, 26, 9, 30, tzinfo=UTC)
words = gs.text(alphabet="abcXYZ0129 .,:%-", min_size=1, max_size=20)
statuses = gs.sampled_from(list(TaskStatus))
days = gs.temporal.dates(min_value=DAY - timedelta(days=10), max_value=DAY + timedelta(days=3))


@hegel.composite
def doses(tc: hegel.TestCase) -> TaskDose | None:
    """No dose, or a product and an amount over 0 ml."""
    if tc.draw(gs.booleans()):
        return None
    amount = tc.draw(gs.floats(min_value=0.01, max_value=500, allow_nan=False, allow_infinity=False))
    return TaskDose(product_id=tc.draw(gs.sampled_from(["co2", "green", "boost"])), amount_ml=amount)


@hegel.composite
def tasks(tc: hegel.TestCase) -> list[Task]:
    """A few tasks around today: to-dos in either slot, and doses."""
    count = tc.draw(gs.integers(min_value=0, max_value=6))
    drawn = [tc.draw(doses()) for _ in range(count)]
    return [
        Task(
            id=f"t{index}",
            day=tc.draw(days),
            slot=Slot.DOSE if dose is not None else tc.draw(gs.sampled_from(list(Slot))),
            text=tc.draw(words),
            status=tc.draw(statuses),
            dose=dose,
        )
        for index, dose in enumerate(drawn)
    ]


@hegel.test
def test_times_round_trip(tc: hegel.TestCase) -> None:
    moment = time(tc.draw(gs.integers(min_value=0, max_value=23)), tc.draw(gs.integers(min_value=0, max_value=59)))

    assert parse_time(format_time(moment)) == moment


@hegel.test
def test_summary_round_trips_for_plain_text(tc: hegel.TestCase) -> None:
    text = tc.draw(words).strip()
    tc.assume(parse_summary(text) == (TaskStatus.OPEN, text) and text != "")
    status = tc.draw(statuses)
    task = Task(id="t", day=DAY, slot=Slot.TASK, text=text, status=status)

    assert parse_summary(summary_for(task)) == (status, text)


@hegel.test
def test_title_round_trips_the_state_and_pin(tc: hegel.TestCase) -> None:
    text = tc.draw(words).strip()
    tc.assume(parse_summary(text) == (TaskStatus.OPEN, text) and text != "")
    status = tc.draw(statuses)
    pinned = tc.draw(gs.booleans())
    task = Task(id="t", day=DAY, slot=Slot.TASK, text=text, status=status, pinned=pinned)

    assert parse_title(title_for(task)) == (status, pinned, text)


@hegel.test
def test_split_tasks_gives_trimmed_parts_without_separators(tc: hegel.TestCase) -> None:
    parts = split_tasks(tc.draw(words))

    assert all(part and part == part.strip() and ", " not in part for part in parts)


@hegel.test
def test_actions_round_trip(tc: hegel.TestCase) -> None:
    status = tc.draw(gs.sampled_from([TaskStatus.COMPLETE, TaskStatus.SKIP]))
    task_id = tc.draw(gs.text(alphabet="0123456789ABCDEFGHJKMNPQRSTVWXYZ", min_size=1, max_size=26))

    assert parse_action(action_for(status, task_id)) == (status, task_id)


@hegel.test
def test_a_task_round_trips_through_its_record_with_its_dose(tc: hegel.TestCase) -> None:
    for task in tc.draw(tasks()):
        assert Task.from_record(task.id, task.to_record()) == task


@hegel.test
def test_a_dose_task_is_always_in_the_dose_slot(tc: hegel.TestCase) -> None:
    for task in tc.draw(tasks()):
        assert task.dose is None or task.slot is Slot.DOSE


@hegel.test
def test_due_tasks_are_open_and_today(tc: hegel.TestCase) -> None:
    plan = tc.draw(tasks())
    slot = tc.draw(gs.sampled_from(list(Slot)))

    due = tasks_due(plan, DAY, slot)

    assert all(task.status is TaskStatus.OPEN and task.day == DAY and task.slot is slot for task in due)
    assert len(due) == sum(
        1 for task in plan if task.status is TaskStatus.OPEN and task.day == DAY and task.slot is slot
    )


@hegel.composite
def repeats(tc: hegel.TestCase) -> Series:
    """A repeating task, every few days or on a few weekdays, that may end."""
    start = tc.draw(gs.temporal.dates(min_value=DAY - timedelta(days=30), max_value=DAY))
    until = tc.draw(gs.one_of(gs.just(None), gs.temporal.dates(min_value=start, max_value=DAY + timedelta(days=30))))
    if tc.draw(gs.booleans()):
        return Series(
            id="s", start=start, slot=Slot.TASK, text="T", every_days=tc.draw(gs.integers(1, 14)), until=until
        )
    weekdays: list[Weekday] = tc.draw(gs.lists(gs.sampled_from(list(Weekday)), min_size=1, max_size=3))
    return Series(id="s", start=start, slot=Slot.TASK, text="T", weekdays=tuple(weekdays), until=until)


@hegel.test
def test_roll_forward_leaves_no_open_task_before_today(tc: hegel.TestCase) -> None:
    plan = tc.draw(tasks())

    changed = {task.id: task for task in roll_forward(plan, {}, DAY, NOW)}
    after = [changed.get(task.id, task) for task in plan]

    assert not any(task.status is TaskStatus.OPEN and task.day < DAY for task in after)
    assert all(task.id in changed for task in plan if task.status is TaskStatus.OPEN and task.day < DAY)
    assert all(task.status in (TaskStatus.OPEN, TaskStatus.MISSED) for task in changed.values())
    assert all(task.planned < DAY for task in changed.values())


@hegel.test
def test_roll_forward_leaves_one_open_copy_of_each_task_today(tc: hegel.TestCase) -> None:
    plan = tc.draw(tasks())

    changed = {task.id: task for task in roll_forward(plan, {}, DAY, NOW)}
    rolled = [task for task in changed.values() if task.status is TaskStatus.OPEN]
    planned_today = [task for task in plan if task.day == DAY and task.status is TaskStatus.OPEN]
    texts = [" ".join(task.text.lower().split()) for task in [*rolled, *planned_today]]

    assert len(texts) == len(set(texts))


@hegel.test
def test_a_late_occurrence_is_missed_exactly_when_its_series_comes_round_again(tc: hegel.TestCase) -> None:
    series = tc.draw(repeats())
    days = series.dates(series.start, DAY - timedelta(days=1))
    tc.assume(days != [])
    late = series.occurrence(tc.draw(gs.sampled_from(days)))

    [changed] = roll_forward([late], {"s": series}, DAY, NOW)

    assert (changed.status is TaskStatus.MISSED) == (series.dates(late.day + timedelta(days=1), DAY) != [])


@hegel.test
def test_shifting_a_series_never_brings_an_occurrence_too_close(tc: hegel.TestCase) -> None:
    series = tc.draw(repeats())
    days = series.dates(series.start, DAY - timedelta(days=1))
    tc.assume(days != [])
    planned = tc.draw(gs.sampled_from(days))
    done = tc.draw(gs.temporal.dates(min_value=planned, max_value=DAY + timedelta(days=10)))

    moved = shift_series(series, planned, done) or series
    after = done + timedelta(days=1)
    upcoming = moved.dates(after, after + timedelta(days=MAX_EVERY_DAYS * 2))

    assert moved.until == series.until
    assert moved.text == series.text
    if done > planned and series.every_days is not None:
        assert all((day - done).days >= series.every_days for day in upcoming)
    if done > planned and series.weekdays:
        assert {day.weekday() for day in upcoming} <= {day.number for day in series.weekdays}
        assert all((day - done).days * 2 >= _weekday_gap(series, day) for day in upcoming[:1])


@hegel.test
def test_a_follower_on_the_same_repeat_moves_on_exactly_as_its_leader(tc: hegel.TestCase) -> None:
    leader = tc.draw(repeats())
    days = leader.dates(leader.start, DAY - timedelta(days=1))
    tc.assume(days != [])
    late = leader.occurrence(tc.draw(gs.sampled_from(days)))
    done = replace(late, due=late.day).edit(now=NOW, status=TaskStatus.COMPLETE).to_record()
    chain = [leader, *(replace(leader, id=f"f{n}", after=leader.id if n == 0 else f"f{n - 1}") for n in range(3))]
    series = {found.id: found.to_record() for found in chain}

    moved = series_shift_targets([(Collection.TASKS, late.id, done)], lambda c, i: series.get(i), series, DAY)

    records = [
        {**record, "after": None} for collection, _, record in moved if collection is Collection.SERIES and record
    ]
    assert len(records) in {0, len(chain)}
    assert all(record == records[0] for record in records)


@hegel.test
def test_shifting_on_time_changes_nothing(tc: hegel.TestCase) -> None:
    series = tc.draw(repeats())
    planned = tc.draw(days)

    assert shift_series(series, planned, planned - timedelta(days=tc.draw(gs.integers(0, 5)))) is None


@hegel.test
def test_import_never_duplicates_and_a_second_import_adds_nothing(tc: hegel.TestCase) -> None:
    existing = tc.draw(tasks())
    events = [
        PlanEvent(day=tc.draw(days), summary=tc.draw(words), description="")
        for _ in range(tc.draw(gs.integers(min_value=0, max_value=5)))
    ]
    counter = itertools.count()

    imported = import_tasks(existing, events, lambda: f"n{next(counter)}")

    keys = [(task.day, task.text.casefold()) for task in [*existing, *imported]]
    assert len(set(keys[len(existing) :])) == len(imported)
    assert not {(task.day, task.text.casefold()) for task in existing} & set(keys[len(existing) :])
    assert import_tasks([*existing, *imported], events, lambda: f"n{next(counter)}") == []


@hegel.composite
def series(tc: hegel.TestCase) -> Series:
    """A repeating task around today, every some days or weekly."""
    start = tc.draw(days)
    weekly = tc.draw(gs.booleans())
    chosen: list[Weekday] = tc.draw(gs.lists(gs.sampled_from(list(Weekday)), min_size=1, max_size=7))
    skipped: list[date] = tc.draw(gs.lists(days, max_size=4))
    until = tc.draw(gs.one_of(gs.just(None), gs.temporal.dates(min_value=start, max_value=start + timedelta(days=60))))
    dose = tc.draw(doses())
    return Series(
        id=tc.draw(gs.text(alphabet="0123456789ABC@", min_size=1, max_size=8)),
        start=start,
        slot=Slot.TASK if dose is None else Slot.DOSE,
        text="Water change" if dose is None else dose.text("ARKA Bio-CO2"),
        dose=dose,
        every_days=None if weekly else tc.draw(gs.integers(min_value=1, max_value=MAX_EVERY_DAYS)),
        weekdays=tuple(chosen) if weekly else (),
        until=until,
        skipped=tuple(skipped),
    )


@hegel.test
def test_series_dates_are_the_days_it_occurs_on_and_it_round_trips(tc: hegel.TestCase) -> None:
    repeating = tc.draw(series())
    first = tc.draw(days)
    last = first + timedelta(days=tc.draw(gs.integers(min_value=0, max_value=60)))

    every_day = [first + timedelta(days=step) for step in range((last - first).days + 1)]

    assert repeating.dates(first, last) == [day for day in every_day if repeating.occurs_on(day)]
    assert Series.from_record(repeating.id, repeating.to_record()) == repeating
    assert all(repeating.occurrence(day).dose == repeating.dose for day in repeating.dates(first, last))
    assert all(parse_occurrence_id(occurrence_id(repeating.id, day)) == (repeating.id, day) for day in every_day)
