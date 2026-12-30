"""Hegel properties for away periods: moving the plan out of them and putting it back."""

from collections import Counter
from datetime import date, timedelta
import itertools

import hegel
from hegel import generators as gs

from custom_components.tankkeeper.away import Away, check_overlap, plan_away, restore, task_changes
from custom_components.tankkeeper.domain import InvalidInputError
from custom_components.tankkeeper.plan import Slot, Task, TaskStatus

DAY = date(2026, 12, 14)
texts = gs.sampled_from(["Bio-CO2 3.6 ml", "Easy-Life 2 ml", "Full test", "Rinse sponge", "Water change 25%"])
days = gs.temporal.dates(min_value=DAY - timedelta(days=4), max_value=DAY + timedelta(days=10))
FAR_BACK = DAY - timedelta(days=30)


@hegel.composite
def periods(tc: hegel.TestCase) -> Away:
    """A period of one to seven days around DAY."""
    start = tc.draw(days)
    return Away(id="a", start=start, end=start + timedelta(days=tc.draw(gs.integers(min_value=0, max_value=6))))


@hegel.composite
def tasks(tc: hegel.TestCase) -> list[Task]:
    """A few tasks around DAY, doses in the dose slot."""
    count = tc.draw(gs.integers(min_value=0, max_value=10))
    found = []
    for index in range(count):
        text = tc.draw(texts)
        found.append(
            Task(
                id=f"t{index}",
                day=tc.draw(days),
                slot=Slot.DOSE if text.endswith(" ml") else Slot.TASK,
                text=text,
                status=tc.draw(gs.one_of(gs.just(TaskStatus.OPEN), gs.sampled_from(list(TaskStatus)))),
            )
        )
    return found


def _plan(period: Away, plan: list[Task], prep: list[str], catch_up: list[str], today: date = FAR_BACK) -> list[Task]:
    ids = (f"n{index}" for index in itertools.count())
    return plan_away(
        period,
        plan,
        prep=prep,
        catch_up=catch_up,
        slot_for=lambda text: Slot.DOSE if text.endswith(" ml") else Slot.TASK,
        new_id=lambda: next(ids),
        today=today,
    )


def _after(plan: list[Task], changed: list[Task]) -> list[Task]:
    by_id = {task.id: task for task in plan} | {task.id: task for task in changed}
    return list(by_id.values())


@hegel.test
def test_no_open_task_is_left_in_the_period(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())
    after = _after(plan, _plan(period, plan, [], []))

    assert not [task for task in after if task.status is TaskStatus.OPEN and period.covers(task.day)]


@hegel.test
def test_only_open_tasks_in_the_period_change(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())
    changed = {task.id for task in _plan(period, plan, [], [])}

    assert changed == {task.id for task in plan if task.status is TaskStatus.OPEN and period.covers(task.day)}


@hegel.test
def test_a_moved_task_lands_on_an_edge_and_keeps_its_text(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())
    before = {task.id: task for task in plan}

    for task in _plan(period, plan, [], []):
        assert task.text == before[task.id].text
        if task.status is TaskStatus.OPEN:
            assert task.day in {period.last_home, period.first_back}
            assert task.slot is Slot.DOSE or task.day == period.first_back


@hegel.test
def test_no_day_gets_a_dose_twice_it_did_not_already_have_open_or_done(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())
    prep, catch_up = tc.draw(gs.lists(texts, max_size=3)), tc.draw(gs.lists(texts, max_size=3))
    after = _after(plan, _plan(period, plan, prep, catch_up))

    def doubled(items: list[Task]) -> set[tuple[date, str]]:
        counts = Counter((task.day, task.text) for task in items if not task.status.dropped)
        return {key for key, count in counts.items() if count > 1}

    assert doubled(after) <= doubled(plan)


@hegel.test
def test_tests_in_the_period_are_skipped(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())

    for task in _plan(period, plan, [], []):
        if task.is_test:
            assert task.status is TaskStatus.SKIP


@hegel.test
def test_restore_puts_back_every_record_it_changed(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())
    stored = {task.id: task.to_record() for task in plan if tc.draw(gs.booleans())}
    today = tc.draw(days)
    changed = _plan(period, plan, tc.draw(gs.lists(texts, max_size=2)), tc.draw(gs.lists(texts, max_size=2)), today)
    applied = Away(id=period.id, start=period.start, end=period.end, changes=task_changes(changed, plan, stored))
    after = stored | {task.id: task.to_record() for task in changed}

    put_back = restore(applied, after, today)
    restored = {key: value for key, value in (after | put_back).items() if value is not None}

    assert restored == stored


@hegel.test
def test_restore_keeps_a_change_the_owner_made_since(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())
    changed = _plan(period, plan, [], [])
    tc.assume(bool(changed))
    applied = Away(id=period.id, start=period.start, end=period.end, changes=task_changes(changed, plan, {}))
    after = {task.id: task.to_record() for task in changed}
    touched = changed[0].id
    after[touched] = {**after[touched], "status": "done"}

    assert touched not in restore(applied, after, FAR_BACK)


@hegel.test
def test_days_before_today_are_left_as_they_are(tc: hegel.TestCase) -> None:
    period, plan, today = tc.draw(periods()), tc.draw(tasks()), tc.draw(days)
    prep, catch_up = tc.draw(gs.lists(texts, max_size=2)), tc.draw(gs.lists(texts, max_size=2))
    before = {task.id: task.day for task in plan}

    for task in _plan(period, plan, prep, catch_up, today):
        assert before.get(task.id, today) >= today
        assert task.day >= today


@hegel.test
def test_restore_does_not_reopen_a_day_that_has_passed(tc: hegel.TestCase) -> None:
    period, plan = tc.draw(periods()), tc.draw(tasks())
    changed = _plan(period, plan, [], [])
    applied = Away(id=period.id, start=period.start, end=period.end, changes=task_changes(changed, plan, {}))
    later = tc.draw(days)
    after = {task.id: task.to_record() for task in changed}

    for task_id, record in restore(applied, after, later).items():
        on = next(change.on for change in applied.changes if change.task_id == task_id)
        assert on is not None
        assert on >= later
        assert record is None or str(record["date"]) >= later.isoformat()


@hegel.test
def test_periods_that_share_a_day_are_refused(tc: hegel.TestCase) -> None:
    first, second = tc.draw(periods()), tc.draw(periods())
    second = Away(id="b", start=second.start, end=second.end)
    shares_a_day = any(first.covers(second.start + timedelta(days=offset)) for offset in range(second.days))

    try:
        check_overlap(second, [first])
    except InvalidInputError:
        assert shares_a_day
    else:
        assert not shares_a_day
