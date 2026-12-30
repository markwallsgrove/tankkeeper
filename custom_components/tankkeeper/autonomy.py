"""Which plan changes a review may apply itself, and which wait for the owner. No Home Assistant imports.

A review's change applies itself when it only moves, adds or drops routine tasks and stays inside the guardrails.
Doses with a new product or amount, dropped doses, stopped routines, pinned or finished tasks, big water changes and
anything outside the plan wait for the owner.
"""

from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from itertools import pairwise
import re

from .domain import Change, Collection, Record
from .plan import REPEAT_DAYS, Slot, Task, TaskDose, TaskStatus, parse_occurrence_id, plan_tasks

PLAN_DAYS = REPEAT_DAYS
MAX_AUTO_PER_DAY = 10
MAX_WATER_CHANGE_PERCENT = 30.0
WATER_CHANGE_GAP_DAYS = 2
PLAN_COLLECTIONS = frozenset({Collection.TASKS, Collection.SERIES})
_WATER_CHANGE = re.compile(r"\bwater change\b", re.IGNORECASE)
_PERCENT = re.compile(r"([0-9]+(?:\.[0-9]+)?)\s*%")
_STRICT_WATER_CHANGE = re.compile(r"water change [0-9]+(?:\.[0-9]+)?\s*%", re.IGNORECASE)
_CHECKED_WORDS = re.compile(r"[0-9]\s*ml\b|%|\bwater\b|\bdos(?:e|ing)\b", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class Ask:
    """The change waits for the owner, for this reason."""

    reason: str


@dataclass(frozen=True, slots=True)
class Auto:
    """The change may apply itself."""


type Verdict = Auto | Ask


def is_water_change(text: str) -> bool:
    """Whether a task's text is a water change."""
    return _WATER_CHANGE.search(text) is not None


def water_change_percent(text: str) -> float | None:
    """The size of a water change from its text, such as 25 from Water change 25%, or None when not given."""
    match = _PERCENT.search(text)
    return None if match is None else float(match[1])


def judge(
    records: Mapping[Collection, Mapping[str, Record]],
    changes: Iterable[Change],
    *,
    today: date,
    applied_today: int,
) -> Verdict:
    """Whether a review's change may apply itself to the records, given how many already did today."""
    given = tuple(changes)
    if applied_today >= MAX_AUTO_PER_DAY:
        return Ask(f"{MAX_AUTO_PER_DAY} changes already applied themselves today")
    for change in given:
        if reason := _record_reason(change):
            return Ask(reason)
    first, last = today - timedelta(days=PLAN_DAYS), today + timedelta(days=2 * PLAN_DAYS)
    planned = plan_tasks(records[Collection.TASKS], records[Collection.SERIES], first, last)
    before = _live(planned, today)
    known = _Known(doses=_known_doses(before), products=_product_names(records[Collection.PRODUCTS]))
    if reason := _task_reason(given, records[Collection.SERIES], known, today) or _series_reason(given, known):
        return Ask(reason)
    after_records = _applied(records, given)
    planned_after = plan_tasks(after_records[Collection.TASKS], after_records[Collection.SERIES], first, last)
    if _doses(_open_or_done(planned)) - _doses(_open_or_done(planned_after)):
        return Ask("It drops a dose")
    return _plan_verdict(before, _live(planned_after, today), known)


@dataclass(frozen=True, slots=True, kw_only=True)
class _Known:
    """The doses already planned, and the names of the products, casefolded, that a to-do must not quietly name."""

    doses: frozenset[TaskDose]
    products: frozenset[str]


def _product_names(products: Mapping[str, Record]) -> frozenset[str]:
    return frozenset(str(product["name"]).casefold() for product in products.values() if product.get("name"))


def _record_reason(change: Change) -> str | None:
    """Why one record change must wait, judged from the record alone."""
    if change.collection not in PLAN_COLLECTIONS:
        return f"It changes {change.collection.value}, not only the plan"
    records = [record for record in (change.before, change.after) if record is not None]
    if any(record.get("pinned") is True for record in records):
        return "It changes a pinned task"
    if any(_dose_slot_todo(record) for record in records):
        return "It changes a task in the dose slot with no product and amount"
    if change.collection is Collection.TASKS and any(
        record.get("state") != TaskStatus.OPEN.value for record in records
    ):
        return "It changes a finished task"
    if change.collection is Collection.SERIES and change.before is not None and _ends_sooner(change):
        return "It stops a routine"
    return None


def _dose_slot_todo(record: Record) -> bool:
    """Whether a task or routine is in the dose slot without a dose."""
    return record.get("slot") == Slot.DOSE.value and record.get("dose") is None


def _series_reason(changes: tuple[Change, ...], known: _Known) -> str | None:
    """Why a new or changed routine must wait.

    A routine's days reach past any window the guardrails can check, so a routine that is, or was, a dose, a water
    change or text the checks can't read always waits.
    """
    for change in changes:
        if change.collection is not Collection.SERIES or change.after == change.before:
            continue
        if any(_routine_matters(record, known) for record in (change.before, change.after) if record is not None):
            return "It changes a routine dose or water change"
    return None


def _routine_matters(record: Record, known: _Known) -> bool:
    """Whether a routine is a dose, a water change, or names an amount, water or a product."""
    text = str(record.get("text", ""))
    return record.get("dose") is not None or is_water_change(text) or _todo_reason(text, known) is not None


def _task_reason(changes: tuple[Change, ...], series: Mapping[str, Record], known: _Known, today: date) -> str | None:
    """Why a one-off task change must wait.

    It is dated past the plan's 28 days, where the guardrails can't see, or it leaves a task open on a day gone
    by, which the guardrails don't count but which rolls to today. Or it changes an occurrence of a routine that
    matters: a routine's occurrences are the routine's to change.
    """
    last = today + timedelta(days=PLAN_DAYS)
    for change in changes:
        if change.collection is not Collection.TASKS:
            continue
        if any(str(record.get("date", "")) > last.isoformat() for record in (change.before, change.after) if record):
            return "It changes a task after the plan's 28 days"
        after = change.after
        if (
            after is not None
            and after.get("state") == TaskStatus.OPEN.value
            and str(after.get("date", "")) < today.isoformat()
        ):
            return "It plans a task on a day gone by"
        occurrence = parse_occurrence_id(change.record_id)
        if occurrence is None:
            continue
        series_id, day = occurrence
        if day > last:
            return "It changes a task after the plan's 28 days"
        routine = series.get(series_id)
        if routine is not None and _routine_matters(routine, known):
            return "It changes a routine dose or water change"
    return None


def _known_doses(tasks: list[Task]) -> frozenset[TaskDose]:
    return frozenset(task.dose for task in tasks if task.dose is not None)


def _ends_sooner(change: Change) -> bool:
    """Whether a routine is removed or now ends before it did."""
    if change.after is None:
        return True
    before_until, after_until = change.before and change.before.get("until"), change.after.get("until")
    if after_until is None:
        return False
    return before_until is None or str(after_until) < str(before_until)


def _applied(
    records: Mapping[Collection, Mapping[str, Record]], changes: tuple[Change, ...]
) -> dict[Collection, dict[str, Record]]:
    copied = {collection: dict(records[collection]) for collection in PLAN_COLLECTIONS}
    for change in changes:
        if change.after is None:
            copied[change.collection].pop(change.record_id, None)
        else:
            copied[change.collection][change.record_id] = change.after
    return copied


def _live(tasks: list[Task], today: date) -> list[Task]:
    """The tasks that count for the guardrails: not skipped, and open ones only from today."""
    return [
        task
        for task in tasks
        if task.status is TaskStatus.COMPLETE or (task.status is TaskStatus.OPEN and task.day >= today)
    ]


def _open_or_done(tasks: list[Task]) -> list[Task]:
    """Every task not skipped or missed, overdue ones too, so removing an overdue dose counts as dropping it."""
    return [task for task in tasks if not task.status.dropped]


def _plan_verdict(before: list[Task], after: list[Task], known: _Known) -> Verdict:
    added = Counter(map(_key, after)) - Counter(map(_key, before))
    reasons = (
        "It drops a dose" if _doses(before) - _doses(after) else None,
        *(_added_reason(text, dose, known) for _, text, dose in sorted(added, key=lambda key: key[:2])),
        f"It puts water changes less than {WATER_CHANGE_GAP_DAYS} days apart"
        if _close_water_changes(after) > _close_water_changes(before)
        else None,
        "It doses one product twice in a day" if _double_doses(after) > _double_doses(before) else None,
    )
    reason = next((reason for reason in reasons if reason is not None), None)
    return Auto() if reason is None else Ask(reason)


def _added_reason(text: str, dose: TaskDose | None, known: _Known) -> str | None:
    """Why a task new to the plan must wait: a dose never planned before, or a to-do that must."""
    if dose is not None:
        return None if dose in known.doses else f"{text} is a new dose"
    return _todo_reason(text, known)


def _todo_reason(text: str, known: _Known) -> str | None:
    """Why a to-do must wait: a big or unsized water change, or text that names an amount, water or a product."""
    if is_water_change(text):
        percent = water_change_percent(text)
        if percent is None:
            return f"{text} does not say how much water"
        if percent > MAX_WATER_CHANGE_PERCENT:
            return f"{text} is over {MAX_WATER_CHANGE_PERCENT:g}%"
        if _STRICT_WATER_CHANGE.fullmatch(text.strip()):
            return None
    if _CHECKED_WORDS.search(text) or any(product in text.casefold() for product in known.products):
        return f"{text} is not a dose or water change TankKeeper can check"
    return None


def _key(task: Task) -> tuple[date, str, TaskDose | None]:
    return task.day, task.text, task.dose


def _doses(tasks: list[Task]) -> Counter[TaskDose]:
    """How many doses of each kind there are, so a dose that only moves day is not counted as dropped."""
    return Counter(task.dose for task in tasks if task.dose is not None)


def _close_water_changes(tasks: list[Task]) -> int:
    days = sorted(task.day for task in tasks if is_water_change(task.text))
    return sum(1 for first, second in pairwise(days) if (second - first).days < WATER_CHANGE_GAP_DAYS)


def _double_doses(tasks: list[Task]) -> int:
    counts = Counter((task.day, task.dose.product_id) for task in tasks if task.dose is not None)
    return sum(count - 1 for count in counts.values() if count > 1)
