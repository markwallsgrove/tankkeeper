"""Away periods: the days nobody is home, and how the plan moves around them.

While away, nothing is reminded or fed, and the late-test and skipped-dose rules leave those days out. Adding an away
period moves the open tasks out of it: a dose to the nearer edge (the last day home, or the first day back on a tie
the last day home), at its normal amount and never twice on one day; filter care and other tasks to the first day
back; a test is skipped. It adds the prep tasks on the last day home and the catch-up tasks on the first day back.
Days before today are left as they are. The away record keeps every task it changed, so taking it away puts back the
ones from today on: one from a day gone by goes to today, but a dose stays where it was moved.

No Home Assistant imports.
"""

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
import re

from .autonomy import is_water_change, water_change_percent
from .domain import InvalidInputError, JsonValue, Record, dose_for_volume
from .plan import Slot, Task, TaskStatus

MAX_AWAY_DAYS = 60
_CONDITIONER = re.compile(r"condition|dechlorinat", re.IGNORECASE)


@dataclass(frozen=True, slots=True, kw_only=True)
class TaskChange:
    """One task an away period changed: its stored record before and after, None for no record.

    origin is the day the task was on, None for a task the period added. A repeating task's occurrence or filter care
    has an origin but no record before.
    """

    task_id: str
    origin: date | None
    before: Record | None
    after: Record | None

    @property
    def added(self) -> bool:
        """Whether the away period added the task, as a prep or catch-up task."""
        return self.origin is None

    @property
    def on(self) -> date | None:
        """The day the away period left the task on, None when it left no record."""
        return None if self.after is None else date.fromisoformat(str(self.after["date"]))

    def unchanged(self, stored: Mapping[str, Record]) -> bool:
        """Whether the task is still as the away period left it."""
        return stored.get(self.task_id) == self.after

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {
            "task_id": self.task_id,
            "origin": None if self.origin is None else self.origin.isoformat(),
            "before": self.before,
            "after": self.after,
        }

    @classmethod
    def from_json(cls, data: JsonValue) -> TaskChange:
        """Read from storage."""
        if not isinstance(data, dict):
            raise ValueError("A task change is an object")
        before, after, origin = data.get("before"), data.get("after"), data.get("origin")
        return cls(
            task_id=str(data["task_id"]),
            origin=date.fromisoformat(origin) if isinstance(origin, str) else None,
            before=before if isinstance(before, dict) else None,
            after=after if isinstance(after, dict) else None,
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class Away:
    """Days nobody is home, from start to end, both away."""

    id: str
    start: date
    end: date
    note: str = ""
    changes: tuple[TaskChange, ...] = ()

    def __post_init__(self) -> None:
        """Check the days."""
        if self.end < self.start:
            raise InvalidInputError("An away period ends on or after the day it starts")
        if (self.end - self.start).days + 1 > MAX_AWAY_DAYS:
            raise InvalidInputError(f"An away period is at most {MAX_AWAY_DAYS} days")

    @property
    def last_home(self) -> date:
        """The day before leaving."""
        return self.start - timedelta(days=1)

    @property
    def first_back(self) -> date:
        """The day after coming back."""
        return self.end + timedelta(days=1)

    @property
    def days(self) -> int:
        """How many days away."""
        return (self.end - self.start).days + 1

    def covers(self, day: date) -> bool:
        """Whether nobody is home on the day."""
        return self.start <= day <= self.end

    def overlaps(self, other: Away) -> bool:
        """Whether the two periods share a day."""
        return self.start <= other.end and other.start <= self.end

    def added_texts(self, stored: Mapping[str, Record]) -> tuple[list[str], list[str]]:
        """The prep and catch-up tasks the period added that are still as it left them, by text."""
        added = [
            (change.on, str(change.after["text"]))
            for change in self.changes
            if change.added and change.after is not None and change.on is not None and change.unchanged(stored)
        ]
        return [text for day, text in added if day < self.start], [text for day, text in added if day > self.end]

    def summary(self) -> str:
        """The dates, for history and alerts."""
        return f"{self.start.isoformat()} to {self.end.isoformat()}"

    def to_record(self) -> Record:
        """Serialise for storage."""
        return {
            "start": self.start.isoformat(),
            "end": self.end.isoformat(),
            "note": self.note,
            "changes": [change.to_json() for change in self.changes],
        }

    @classmethod
    def from_record(cls, away_id: str, record: Record) -> Away:
        """Read from storage."""
        changes = record.get("changes")
        return cls(
            id=away_id,
            start=date.fromisoformat(str(record["start"])),
            end=date.fromisoformat(str(record["end"])),
            note=str(record.get("note") or ""),
            changes=tuple(TaskChange.from_json(item) for item in changes) if isinstance(changes, list) else (),
        )


def away_on(periods: Iterable[Away], day: date) -> Away | None:
    """The away period that covers the day, or None when someone is home."""
    return next((period for period in periods if period.covers(day)), None)


def check_overlap(period: Away, others: Iterable[Away]) -> None:
    """Raise InvalidInputError when the period shares a day with another one."""
    for other in others:
        if other.id != period.id and other.overlaps(period):
            raise InvalidInputError(
                f"Away {period.summary()} overlaps away {other.summary()}: change that one to cover both"
            )


def plan_away(
    period: Away,
    tasks: Sequence[Task],
    *,
    prep: Sequence[str],
    catch_up: Sequence[str],
    slot_for: Callable[[str], Slot],
    new_id: Callable[[], str],
    today: date,
) -> list[Task]:
    """The tasks that change to keep the plan out of the away period, and the new prep and catch-up tasks.

    Every open task in the period from today on moves or is skipped. A dose goes to the nearer edge that is not
    past, at its normal amount; one that would land on a day with the same dose open or done is skipped, so no day
    gets a double dose. Prep tasks are left out once the last day home is past.
    """
    note = f"Away {period.summary()}"
    planned_on: dict[date, set[str]] = {}
    for task in tasks:
        if task.status is not TaskStatus.SKIP and not period.covers(task.day):
            planned_on.setdefault(task.day, set()).add(_key(task.text))
    changed: list[Task] = []
    for task in sorted(tasks, key=lambda item: (item.day, item.id)):
        if task.status is not TaskStatus.OPEN or not period.covers(task.day) or task.day < today:
            continue
        day = _edge_for(period, task, today)
        if day is None or _key(task.text) in planned_on.get(day, set()):
            changed.append(replace(task, status=TaskStatus.SKIP, note=_noted(task.note, note)))
            continue
        planned_on.setdefault(day, set()).add(_key(task.text))
        changed.append(replace(task, day=day, note=_noted(task.note, f"Moved from {task.day.isoformat()}: {note}")))
    for day, texts in ((period.last_home, prep), (period.first_back, catch_up)):
        for text in texts:
            if day < today or _key(text) in planned_on.get(day, set()):
                continue
            planned_on.setdefault(day, set()).add(_key(text))
            changed.append(Task(id=new_id(), day=day, slot=slot_for(text), text=text.strip(), note=note))
    return changed


def task_changes(
    changed: Iterable[Task], planned: Iterable[Task], stored: Mapping[str, Record]
) -> tuple[TaskChange, ...]:
    """What storing the changed tasks does to the stored records. planned is the plan they came from."""
    origins = {task.id: task.day for task in planned}
    return tuple(
        TaskChange(task_id=task.id, origin=origins.get(task.id), before=stored.get(task.id), after=task.to_record())
        for task in changed
    )


def restore(period: Away, stored: Mapping[str, Record], today: date) -> dict[str, Record | None]:
    """The task records that put back what the away period changed, by id. None removes the record.

    A task changed since, such as a moved dose that was given, keeps its change, and so does one the period left on
    a day before today. A task moved from a day before today goes back to today, not to a day gone by, but a dose
    stays where it is, as today may have its own.
    """
    put_back: dict[str, Record | None] = {}
    for change in reversed(period.changes):
        if change.after is None or change.on is None or change.on < today or not change.unchanged(stored):
            continue
        if change.origin is None or change.origin >= today:
            put_back[change.task_id] = change.before
        elif change.after.get("slot") != Slot.DOSE.value:
            record = change.before or {**change.after, "note": _unnoted(str(change.after.get("note") or ""), period)}
            put_back[change.task_id] = {**record, "date": today.isoformat()}
    return put_back


def replan(
    old: Away,
    new: Away,
    stored: Mapping[str, Record],
    today: date,
    *,
    prep: Sequence[str],
    catch_up: Sequence[str],
) -> tuple[dict[str, Record | None], tuple[TaskChange, ...]]:
    """What changing an away period puts back, and the old changes that stay part of it.

    A change that is not put back stays, such as one on a day before today. So does a prep or catch-up task still
    wanted on the same day, so it keeps its id and any reminder sent for it.
    """
    wanted = {
        old.last_home: (new.last_home, {_key(text) for text in prep}),
        old.first_back: (new.first_back, {_key(text) for text in catch_up}),
    }

    def kept(change: TaskChange) -> bool:
        if not change.added or change.after is None or change.on is None:
            return False
        day, keys = wanted.get(change.on, (None, set()))
        return day == change.on and _key(str(change.after["text"])) in keys

    restored = restore(old, stored, today)
    put_back = {
        task_id: record
        for task_id, record in restored.items()
        if not any(change.task_id == task_id and kept(change) for change in old.changes)
    }
    return put_back, tuple(
        change for change in old.changes if change.task_id not in put_back and change.unchanged(stored)
    )


def merge_changes(
    kept: Iterable[TaskChange], changed: Iterable[TaskChange], put_back: Iterable[TaskChange] = ()
) -> tuple[TaskChange, ...]:
    """The old changes that stay, with the new ones. A task put back, then changed again, keeps its first day."""
    stays = {change.task_id: change for change in kept}
    first = {change.task_id: change for change in put_back} | stays
    merged = [
        replace(change, origin=first[change.task_id].origin, before=first[change.task_id].before)
        if change.task_id in first
        else change
        for change in changed
    ]
    again = {change.task_id for change in merged}
    return (*(change for change in stays.values() if change.task_id not in again), *merged)


def water_change_prep(
    text: str, volume_litres: float | None, conditioner: Mapping[str, JsonValue] | None
) -> str | None:
    """The day-before message for a water change task, or None when the task is not one.

    The litres come from the task's percentage of the tank's volume, and the conditioner dose from its label.
    """
    if not is_water_change(text):
        return None
    percent = water_change_percent(text)
    if percent is None or volume_litres is None:
        return "Water change tomorrow: prepare the water"
    litres = round(volume_litres * percent / 100, 1)
    message = f"Water change tomorrow: prepare {_number(litres)} L"
    label = None if conditioner is None else conditioner.get("label_dose")
    if (
        isinstance(label, dict)
        and isinstance(amount := label.get("amount_ml"), int | float)
        and isinstance(per := label.get("per_litres"), int | float)
        and per > 0
    ):
        message += f", conditioner {_number(dose_for_volume(amount, per, litres))} ml"
    return message


def is_conditioner(product: Mapping[str, JsonValue]) -> bool:
    """Whether a product treats tap water, from its name or purpose."""
    return any(_CONDITIONER.search(str(product.get(field) or "")) for field in ("name", "purpose"))


def _edge_for(period: Away, task: Task, today: date) -> date | None:
    """Where a task goes: a dose to the nearer edge not past, a test nowhere (None), the rest to the first day back."""
    if task.slot is Slot.DOSE:
        before = (task.day - period.last_home).days
        after = (period.first_back - task.day).days
        return period.last_home if before <= after and period.last_home >= today else period.first_back
    if task.is_test:
        return None
    return period.first_back


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


def _noted(note: str, line: str) -> str:
    return line if not note else f"{note}\n{line}"


def _unnoted(note: str, period: Away) -> str:
    """The note without the line the period added to it."""
    return "\n".join(line for line in note.split("\n") if not line.endswith(f"Away {period.summary()}"))


def _number(value: float) -> str:
    return f"{value:g}"


def light_line(name: str, periods: Sequence[tuple[datetime, datetime]], now: datetime) -> str:
    """Whether a light went on and off today, from when it was on. A period still open at now means it is on."""
    if not periods:
        return f"{name} did not come on today."
    on = periods[0][0]
    off = periods[-1][1]
    if off >= now:
        return f"{name} came on at {on:%H:%M} and is still on."
    return f"{name} came on at {on:%H:%M} and went off at {off:%H:%M}."


def away_message(period: Away, day: date, lines: Iterable[str], status: str) -> str:
    """The evening message while away."""
    heading = f"Away day {(day - period.start).days + 1} of {period.days}, back {period.first_back:%a %d %b}."
    return "\n".join([heading, *lines, f"Status: {status}."])
