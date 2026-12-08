"""Away periods: the days nobody is home, and how the plan moves around them.

While away, nothing is reminded or fed, and the late-test and skipped-dose rules leave those days out. Adding an away
period moves the open tasks out of it: a dose to the nearer edge (the last day home, or the first day back on a tie
the last day home), at its normal amount and never twice on one day; filter care and other tasks to the first day
back; a test is skipped. It adds the prep tasks on the last day home and the catch-up tasks on the first day back.
The away record keeps every task it changed, so taking it away puts them back.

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
    """One task record an away period changed: what it was and what the away period made it. None is no record."""

    task_id: str
    before: Record | None
    after: Record | None

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {"task_id": self.task_id, "before": self.before, "after": self.after}

    @classmethod
    def from_json(cls, data: JsonValue) -> TaskChange:
        """Read from storage."""
        if not isinstance(data, dict):
            raise ValueError("A task change is an object")
        before, after = data.get("before"), data.get("after")
        return cls(
            task_id=str(data["task_id"]),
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
) -> list[Task]:
    """The tasks that change to keep the plan out of the away period, and the new prep and catch-up tasks.

    Every open task in the period moves or is skipped. A dose goes to the nearer edge at its normal amount; one that
    would land on a day with the same dose open is skipped, so no day gets a double dose.
    """
    note = f"Away {period.summary()}"
    open_on: dict[date, set[str]] = {}
    for task in tasks:
        if task.status is TaskStatus.OPEN and not period.covers(task.day):
            open_on.setdefault(task.day, set()).add(_key(task.text))
    changed: list[Task] = []
    for task in sorted(tasks, key=lambda item: (item.day, item.id)):
        if task.status is not TaskStatus.OPEN or not period.covers(task.day):
            continue
        day = _edge_for(period, task)
        if day is None or _key(task.text) in open_on.get(day, set()):
            changed.append(replace(task, status=TaskStatus.SKIP, note=_noted(task.note, note)))
            continue
        open_on.setdefault(day, set()).add(_key(task.text))
        changed.append(replace(task, day=day, note=_noted(task.note, f"Moved from {task.day.isoformat()}: {note}")))
    for day, texts in ((period.last_home, prep), (period.first_back, catch_up)):
        for text in texts:
            if _key(text) in open_on.get(day, set()):
                continue
            open_on.setdefault(day, set()).add(_key(text))
            changed.append(Task(id=new_id(), day=day, slot=slot_for(text), text=text.strip(), note=note))
    return changed


def task_changes(changed: Iterable[Task], stored: Mapping[str, Record]) -> tuple[TaskChange, ...]:
    """What storing the changed tasks does to the stored records."""
    return tuple(TaskChange(task_id=task.id, before=stored.get(task.id), after=task.to_record()) for task in changed)


def restore(period: Away, stored: Mapping[str, Record]) -> dict[str, Record | None]:
    """The task records that put back what the away period changed, by id. None removes the record.

    A task changed since, such as a moved dose that was given, keeps its change.
    """
    return {
        change.task_id: change.before
        for change in reversed(period.changes)
        if stored.get(change.task_id) == change.after
    }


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


def _edge_for(period: Away, task: Task) -> date | None:
    """Where a task in the period goes: a dose to the nearer edge, a test nowhere, the rest to the first day back."""
    if task.slot is Slot.DOSE:
        before = (task.day - period.last_home).days
        after = (period.first_back - task.day).days
        return period.last_home if before <= after else period.first_back
    if task.is_test:
        return None
    return period.first_back


def _key(text: str) -> str:
    return " ".join(text.split()).casefold()


def _noted(note: str, line: str) -> str:
    return line if not note else f"{note}\n{line}"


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
