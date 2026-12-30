"""Which review changes apply themselves, and which wait for the owner."""

from copy import deepcopy
from datetime import date, timedelta
from itertools import pairwise

import hegel
from hegel import generators as gs
from homeassistant.util.json import JsonValueType as JsonValue
import pytest

from custom_components.tankkeeper.autonomy import (
    MAX_AUTO_PER_DAY,
    MAX_WATER_CHANGE_PERCENT,
    PLAN_DAYS,
    WATER_CHANGE_GAP_DAYS,
    Ask,
    Auto,
    is_water_change,
    judge,
    water_change_percent,
)
from custom_components.tankkeeper.domain import Change, Collection, Record
from custom_components.tankkeeper.plan import Series, Slot, Task, TaskDose, TaskStatus, occurrence_id

TODAY = date(2026, 11, 26)
PRODUCTS: dict[str, Record] = {"co2": {"name": "Bio-CO2"}, "flourish": {"name": "Seachem Flourish"}}
# The dose tasks these tests plan, by their text. Any other text is a to-do.
DOSES = {
    "Bio-CO2 3.6 ml": TaskDose(product_id="co2", amount_ml=3.6),
    "Bio-CO2 5 ml": TaskDose(product_id="co2", amount_ml=5),
    "Bio-CO2 9 ml": TaskDose(product_id="co2", amount_ml=9),
    "Seachem Flourish 1 ml": TaskDose(product_id="flourish", amount_ml=1),
}


def _task(text: str, days: int = 1, **fields: JsonValue) -> Record:
    dose = DOSES.get(text)
    slot = Slot.TASK if dose is None else Slot.DOSE
    return {**Task(id="", day=TODAY + timedelta(days=days), slot=slot, text=text, dose=dose).to_record(), **fields}


def _series(text: str, until: date | None = None) -> Record:
    dose = DOSES.get(text)
    slot = Slot.TASK if dose is None else Slot.DOSE
    return Series(id="", start=TODAY, slot=slot, text=text, every_days=1, until=until, dose=dose).to_record()


def _records(
    tasks: dict[str, Record] | None = None, series: dict[str, Record] | None = None
) -> dict[Collection, dict[str, Record]]:
    return {Collection.TASKS: tasks or {}, Collection.SERIES: series or {}, Collection.PRODUCTS: PRODUCTS}


def _add(record_id: str, record: Record, collection: Collection = Collection.TASKS) -> Change:
    return Change(collection=collection, record_id=record_id, before=None, after=record)


def _move(record_id: str, record: Record, days: int) -> Change:
    moved = {**record, "date": (TODAY + timedelta(days=days)).isoformat()}
    return Change(collection=Collection.TASKS, record_id=record_id, before=record, after=moved)


def _remove(record_id: str, record: Record, collection: Collection = Collection.TASKS) -> Change:
    return Change(collection=collection, record_id=record_id, before=record, after=None)


def _judge(records: dict[Collection, dict[str, Record]], *changes: Change, applied_today: int = 0) -> Auto | Ask:
    return judge(records, changes, today=TODAY, applied_today=applied_today)


@pytest.mark.parametrize(
    ("text", "water_change", "percent"),
    [
        ("Water change 25%", True, 25.0),
        ("Big water change", True, None),
        ("Water changes log review", False, None),
        ("Test pH", False, None),
    ],
)
def test_a_water_change_and_its_size_come_from_the_text(text: str, water_change: bool, percent: float | None) -> None:
    assert (is_water_change(text), water_change_percent(text) if water_change else None) == (water_change, percent)


@pytest.mark.parametrize(
    "change",
    [
        _add("t9", _task("Test pH")),
        _add("t9", _task("Water change 25%", days=5)),
        _add("t9", _task("Water change 30%", days=5)),
        _move("t1", _task("Water change 25%", days=3), 4),
        _move("t2", _task("Bio-CO2 3.6 ml", days=1), 2),
        _remove("t3", _task("Test pH", days=2)),
        _add("t9", _task("Bio-CO2 3.6 ml", days=6)),
    ],
    ids=[
        "a test",
        "a small water change",
        "a water change at the limit",
        "a water change moved a day",
        "a dose moved a day",
        "a test removed",
        "one more of a known dose",
    ],
)
def test_routine_changes_apply_themselves(change: Change) -> None:
    records = _records(
        {
            "t1": _task("Water change 25%", days=3),
            "t2": _task("Bio-CO2 3.6 ml", days=1),
            "t3": _task("Test pH", days=2),
        }
    )
    assert _judge(records, change) == Auto()


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (_add("t9", _task("Bio-CO2 5 ml")), "Bio-CO2 5 ml is a new dose"),
        (_add("t9", _task("Seachem Flourish 1 ml")), "Seachem Flourish 1 ml is a new dose"),
        (_remove("t2", _task("Bio-CO2 3.6 ml", days=1)), "It drops a dose"),
        (_add("t9", _task("Water change 40%", days=6)), "Water change 40% is over 30%"),
        (_add("t9", _task("Water change", days=6)), "Water change does not say how much water"),
        (_add("t9", _task("Water change 10%", days=4)), "It puts water changes less than 2 days apart"),
        (_add("t9", _task("Bio-CO2 3.6 ml", days=1)), "It doses one product twice in a day"),
        (
            _add("x", {"name": "Big"}, Collection.TANK),
            "It changes tank, not only the plan",
        ),
        (_move("t4", _task("Test KH", days=2, pinned=True), 3), "It changes a pinned task"),
        (_move("t5", _task("Test GH", days=2, state=TaskStatus.COMPLETE.value), 3), "It changes a finished task"),
        (_remove("s1", _series("Bio-CO2 3.6 ml"), Collection.SERIES), "It stops a routine"),
    ],
    ids=[
        "a new amount",
        "a new product",
        "a dropped dose",
        "a big water change",
        "an unsized water change",
        "water changes too close",
        "a double dose",
        "outside the plan",
        "a pinned task",
        "a finished task",
        "a stopped routine",
    ],
)
def test_other_changes_wait_for_the_owner(change: Change, reason: str) -> None:
    records = _records(
        {
            "t1": _task("Water change 25%", days=3),
            "t2": _task("Bio-CO2 3.6 ml", days=1),
            "t4": _task("Test KH", days=2, pinned=True),
            "t5": _task("Test GH", days=2, state=TaskStatus.COMPLETE.value),
        },
        {"s1": _series("Bio-CO2 3.6 ml")},
    )
    assert _judge(records, change) == Ask(reason)


def test_a_routine_ending_sooner_waits_but_one_ending_later_applies() -> None:
    series = _series("Test pH", until=TODAY + timedelta(days=10))
    records = _records(series={"s1": series})

    def until(days: int) -> Change:
        after = {**series, "until": (TODAY + timedelta(days=days)).isoformat()}
        return Change(collection=Collection.SERIES, record_id="s1", before=series, after=after)

    assert _judge(records, until(5)) == Ask("It stops a routine")
    assert _judge(records, until(20)) == Auto()


@pytest.mark.parametrize("applied_today", [MAX_AUTO_PER_DAY, MAX_AUTO_PER_DAY + 1])
def test_once_the_daily_limit_is_reached_every_change_waits(applied_today: int) -> None:
    verdict = _judge(_records(), _add("t9", _task("Test pH")), applied_today=applied_today)

    assert verdict == Ask(f"{MAX_AUTO_PER_DAY} changes already applied themselves today")


def test_close_water_changes_already_in_the_plan_do_not_stop_other_changes() -> None:
    records = _records({"t1": _task("Water change 25%", days=3), "t2": _task("Water change 25%", days=4)})

    assert _judge(records, _add("t9", _task("Test pH"))) == Auto()


@pytest.mark.parametrize("days", range(-3, 8))
def test_a_known_dose_can_move_to_any_day_without_another_on_it(days: int) -> None:
    dose = _task("Bio-CO2 3.6 ml", days=1)
    verdict = _judge(_records({"t2": dose}), _move("t2", dose, days))

    # Moved into the past it would roll back to today unchecked, so it waits.
    assert verdict == (Ask("It plans a task on a day gone by") if days < 0 else Auto())


TEXTS = ("Test pH", "Bio-CO2 3.6 ml", "Bio-CO2 5 ml", "Water change 25%", "Water change 40%", "Water change")


@hegel.composite
def plans(tc: hegel.TestCase) -> dict[str, Record]:
    count = tc.draw(gs.integers(min_value=0, max_value=6))
    return {
        f"t{index}": _task(
            tc.draw(gs.sampled_from(TEXTS)),
            days=tc.draw(gs.integers(min_value=-2, max_value=8)),
            pinned=tc.draw(gs.booleans()),
        )
        for index in range(count)
    }


@hegel.composite
def plan_changes(tc: hegel.TestCase, tasks: dict[str, Record]) -> Change:
    days = tc.draw(gs.integers(min_value=-2, max_value=8))
    if not tasks or tc.draw(gs.booleans()):
        return _add("new", _task(tc.draw(gs.sampled_from(TEXTS)), days=days))
    record_id = tc.draw(gs.sampled_from(sorted(tasks)))
    if tc.draw(gs.booleans()):
        return _move(record_id, tasks[record_id], days)
    return _remove(record_id, tasks[record_id])


def _open(tasks: dict[str, Record]) -> list[tuple[int, str]]:
    return sorted(
        ((date.fromisoformat(str(record["date"])) - TODAY).days, str(record["text"]))
        for record in tasks.values()
        if date.fromisoformat(str(record["date"])) >= TODAY
    )


def _after(tasks: dict[str, Record], change: Change) -> dict[str, Record]:
    after = {key: value for key, value in tasks.items() if key != change.record_id}
    return after if change.after is None else {**after, change.record_id: change.after}


@hegel.test
def test_a_change_that_applies_itself_keeps_every_guardrail(tc: hegel.TestCase) -> None:
    tasks = tc.draw(plans())
    change = tc.draw(plan_changes(tasks))
    if _judge(_records(tasks), change) != Auto():
        return
    before, after = _open(tasks), _open(_after(tasks, change))
    doses = [text for _, text in before if text in DOSES]
    assert not any(record.get("pinned") for record in (change.before, change.after) if record is not None)
    assert all(doses.count(text) <= [t for _, t in after].count(text) for text in doses)
    assert all(text not in DOSES or text in doses for _, text in after)
    for day, text in after:
        if is_water_change(text) and (day, text) not in before:
            percent = water_change_percent(text)
            assert percent is not None
            assert percent <= MAX_WATER_CHANGE_PERCENT

    def close(plan: list[tuple[int, str]]) -> int:
        days = [day for day, text in plan if is_water_change(text)]
        return sum(1 for first, second in pairwise(days) if second - first < WATER_CHANGE_GAP_DAYS)

    assert close(after) <= close(before)


@hegel.test
def test_judging_leaves_the_records_as_they_were(tc: hegel.TestCase) -> None:
    tasks = tc.draw(plans())
    records = _records(tasks)
    copied = deepcopy(records)
    _judge(records, tc.draw(plan_changes(tasks)), applied_today=tc.draw(gs.integers(min_value=0, max_value=12)))
    assert records == copied


@pytest.mark.parametrize(
    "text",
    [
        "Bio-CO2 5 ml twice",
        "Water-change 50%",
        "Do a water change 20% now",
        "Change 50% of the water",
        "Double dose",
        "Bio-CO2 top-up",
    ],
)
def test_text_these_checks_cant_read_waits_for_the_owner(text: str) -> None:
    records = _records({"t2": _task("Bio-CO2 3.6 ml", days=1)})

    assert _judge(records, _add("t9", _task(text))) == Ask(f"{text} is not a dose or water change TankKeeper can check")


@pytest.mark.parametrize(
    ("before", "after"),
    [
        (None, _series("Bio-CO2 3.6 ml")),
        (None, _series("Water change 20%")),
        (_series("Water change 20%"), _series("Water change 20%") | {"skipped": [TODAY.isoformat()]}),
        (_series("Water change 20%"), _series("Test pH")),
        (_series("Bio-CO2 5 ml twice"), _series("Test pH")),
    ],
    ids=["a dose", "a water change", "skips a water change", "was a water change", "was text the checks can't read"],
)
def test_a_routine_dose_or_water_change_always_waits(before: Record | None, after: Record) -> None:
    records = _records(series={} if before is None else {"s9": before})

    verdict = _judge(records, Change(collection=Collection.SERIES, record_id="s9", before=before, after=after))

    assert verdict == Ask("It changes a routine dose or water change")


def test_a_routine_that_is_not_a_dose_or_water_change_applies_itself() -> None:
    assert _judge(_records(), _add("s9", _series("Test pH"), Collection.SERIES)) == Auto()


@pytest.mark.parametrize("days", [PLAN_DAYS + 1, 60])
def test_a_task_after_the_plans_28_days_waits(days: int) -> None:
    verdict = _judge(_records(), _add("t9", _task("Test pH", days=days)))

    assert verdict == Ask("It changes a task after the plan's 28 days")


@pytest.mark.parametrize("text", ["Bio-CO2 9 ml", "Water change 80%", "Test pH"])
def test_a_task_left_open_on_a_day_gone_by_waits(text: str) -> None:
    verdict = _judge(_records(), _add("t9", _task(text, days=-1)))

    assert verdict == Ask("It plans a task on a day gone by")


def test_a_water_change_next_to_a_routine_one_just_past_the_window_waits() -> None:
    records = _records({"t1": _task("Water change 20%", days=PLAN_DAYS + 1)}, {"s1": _series("Test pH")})

    verdict = _judge(records, _add("t9", _task("Water change 20%", days=PLAN_DAYS)))

    assert verdict == Ask(f"It puts water changes less than {WATER_CHANGE_GAP_DAYS} days apart")


@pytest.mark.parametrize(
    ("series", "days", "reason"),
    [
        ("Bio-CO2 3.6 ml", 1, "It changes a routine dose or water change"),
        ("Test pH", PLAN_DAYS + 5, "It changes a task after the plan's 28 days"),
    ],
    ids=["of a routine dose", "after the window"],
)
def test_a_change_to_a_routines_occurrence_waits(series: str, days: int, reason: str) -> None:
    records = _records(series={"s1": _series(series)})
    task_id = occurrence_id("s1", TODAY + timedelta(days=days))

    verdict = _judge(records, _add(task_id, _task(series, days=1)))

    assert verdict == Ask(reason)


def test_a_change_to_an_occurrence_of_a_routine_test_applies_itself() -> None:
    records = _records(series={"s1": _series("Test pH")})
    task_id = occurrence_id("s1", TODAY + timedelta(days=1))

    assert _judge(records, _add(task_id, _task("Test pH", days=2))) == Auto()


def test_removing_an_overdue_dose_waits() -> None:
    dose = _task("Bio-CO2 3.6 ml", days=-1)

    verdict = _judge(
        _records({"t2": dose}), Change(collection=Collection.TASKS, record_id="t2", before=dose, after=None)
    )

    assert verdict == Ask("It drops a dose")


@pytest.mark.parametrize("collection", [Collection.TASKS, Collection.SERIES])
def test_a_to_do_in_the_dose_slot_waits(collection: Collection) -> None:
    record = _task("Flourish 2 tabs", slot=Slot.DOSE.value)

    verdict = _judge(_records(), _add("x9", record, collection))

    assert verdict == Ask("It changes a task in the dose slot with no product and amount")


def test_a_to_do_that_reads_like_a_dose_is_not_a_known_dose() -> None:
    records = _records({"t2": _task("Bio-CO2 3.6 ml", days=1)})
    to_do = {**_task("Bio-CO2 3.6 ml", days=2), "slot": Slot.TASK.value}
    to_do.pop("dose")

    verdict = _judge(records, _add("t9", to_do))

    assert verdict == Ask("Bio-CO2 3.6 ml is not a dose or water change TankKeeper can check")


def test_a_dose_of_a_known_product_at_a_new_amount_waits_whatever_its_text() -> None:
    records = _records({"t2": _task("Bio-CO2 3.6 ml", days=1)})
    more: dict[str, JsonValue] = {"product_id": "co2", "amount_ml": 4.0}
    renamed: dict[str, JsonValue] = {**_task("Bio-CO2 3.6 ml", days=3), "dose": more}

    assert _judge(records, _add("t9", renamed)) == Ask("Bio-CO2 3.6 ml is a new dose")
