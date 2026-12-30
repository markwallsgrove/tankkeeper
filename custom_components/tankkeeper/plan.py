"""The plan: tasks, reminder settings, event titles and importing, with no Home Assistant imports."""

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from enum import StrEnum
import itertools
import math
import re

from .domain import Collection, InvalidInputError, JsonValue, NothingToChangeError, Record, TankkeeperError

REMINDERS_ID = "reminders"
FOLLOW_UP_DAYS = 7
DAYS_IN_WEEK = 7
REPEAT_DAYS = 28
MAX_EVERY_DAYS = 365
OCCURRENCE_SEPARATOR = "@"
DETACHED_SEPARATOR = "~"
ACTION_PREFIX = "TANKKEEPER_"
TASK_SEPARATOR = ", "
TASK_LOG_PREFIX = "task_"
TASK_DOSE_PREFIX = "dose_"
_TIME = re.compile(r"(\d{1,2}):(\d{2})(?::00)?")
_PREFIX = re.compile(r"(complete|skip|missed|to do):\s*", re.IGNORECASE)
_SKIP = re.compile(r"skip\b:?\s*", re.IGNORECASE)
_TEST = re.compile(r"\btest", re.IGNORECASE)
PIN = "📌"
_PIN_MARK = re.compile(f"{PIN}\N{VARIATION SELECTOR-16}?\\s*")  # Keyboards often add the selector


class Slot(StrEnum):
    """When in the day a task is due. The time of each slot is a reminder setting."""

    TASK = "task"
    DOSE = "dose"


class TaskStatus(StrEnum):
    """Whether a task is still to do, done, skipped, or missed: left undone until it came round again."""

    OPEN = "open"
    COMPLETE = "complete"
    SKIP = "skip"
    MISSED = "missed"

    @property
    def dropped(self) -> bool:
        """Whether the task was not done and never will be: skipped or missed."""
        return self in (TaskStatus.SKIP, TaskStatus.MISSED)


class Weekday(StrEnum):
    """A day of the week a weekly task repeats on, in Python's weekday order."""

    MON = "mon"
    TUE = "tue"
    WED = "wed"
    THU = "thu"
    FRI = "fri"
    SAT = "sat"
    SUN = "sun"

    @property
    def number(self) -> int:
        """0 for Monday to 6 for Sunday, as date.weekday gives."""
        return list(Weekday).index(self)


class Scope(StrEnum):
    """Which occurrences of a repeating task a change applies to."""

    THIS = "this"
    FUTURE = "future"


class TaskNotOpenError(TankkeeperError):
    """The task was already completed or skipped."""

    key = "task_not_open"


def parse_time(value: str) -> time:
    """A time of day from HH:MM, or HH:MM:00 as Home Assistant's time picker gives it."""
    match = _TIME.fullmatch(value.strip())
    if match is None or int(match[1]) > 23 or int(match[2]) > 59:
        raise ValueError(f"{value!r} is not a time in HH:MM")
    return time(int(match[1]), int(match[2]))


def format_time(value: time) -> str:
    """A time of day as HH:MM."""
    return value.strftime("%H:%M")


@dataclass(frozen=True, slots=True, kw_only=True)
class Reminders:
    """Which notify services get reminders and status alerts, and when reminders go out."""

    notify: tuple[str, ...] = ()
    status_notify: tuple[str, ...] = ()
    task_time: time = time(9)
    dose_time: time = time(12)
    resend_time: time = time(21)

    def slot_time(self, slot: Slot) -> time:
        """The time a slot is due."""
        return self.dose_time if slot is Slot.DOSE else self.task_time

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {
            "notify": list(self.notify),
            "status_notify": list(self.status_notify),
            "task_time": format_time(self.task_time),
            "dose_time": format_time(self.dose_time),
            "resend_time": format_time(self.resend_time),
        }

    @classmethod
    def from_json(cls, data: Record | None) -> Reminders:
        """Read from storage. Missing settings take their defaults."""
        stored = data or {}
        default = cls()
        return cls(
            notify=_names_or(stored.get("notify"), default.notify),
            status_notify=_names_or(stored.get("status_notify"), default.status_notify),
            task_time=_time_or(stored.get("task_time"), default.task_time),
            dose_time=_time_or(stored.get("dose_time"), default.dose_time),
            resend_time=_time_or(stored.get("resend_time"), default.resend_time),
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class TaskDose:
    """The product, by id, and the amount a dose task gives. Completing the task logs this dose."""

    product_id: str
    amount_ml: float

    def __post_init__(self) -> None:
        """Check it names a product and an amount over 0 ml."""
        if not self.product_id:
            raise InvalidInputError("A dose names a product")
        if not (math.isfinite(self.amount_ml) and self.amount_ml > 0):
            raise InvalidInputError("A dose's amount_ml must be a number over 0")

    def text(self, product: str) -> str:
        """The task text for the dose, such as ARKA Bio-CO2 3.6 ml, from the product's name."""
        return f"{product} {self.amount_ml:g} ml"

    def to_record(self) -> Record:
        """Serialise for storage."""
        return {"product_id": self.product_id, "amount_ml": self.amount_ml}

    @classmethod
    def from_record(cls, record: JsonValue) -> TaskDose | None:
        """Read from storage: None when the task has no dose."""
        if not isinstance(record, dict):
            return None
        amount = record["amount_ml"]
        if not isinstance(amount, int | float):
            raise InvalidInputError(f"{amount!r} is not an amount in ml")
        return cls(product_id=str(record["product_id"]), amount_ml=float(amount))


def _check_dose_slot(dose: TaskDose | None, slot: Slot, text: str) -> None:
    """A task or repeating task with a dose is in the dose slot."""
    if dose is not None and slot is not Slot.DOSE:
        raise InvalidInputError(f"{text} gives a dose, so it is in the dose slot")


def _check_dose_text(current: TaskDose | None, text: str, new_text: str | None, new_dose: TaskDose | None) -> None:
    """A dose task's text is its product and amount: it changes only with a new dose."""
    if current is not None and new_dose is None and new_text is not None and new_text != text:
        raise InvalidInputError(f"{text} is a dose: change its product or amount, not its text")


@dataclass(frozen=True, slots=True, kw_only=True)
class Task:
    """One task in the plan. A dose task holds its dose; any other task is a to-do, which logs no dose."""

    id: str
    day: date
    slot: Slot
    text: str
    status: TaskStatus = TaskStatus.OPEN
    note: str = ""
    done_at: str | None = None
    series_id: str | None = None
    pinned: bool = False
    due: date | None = None  # The day it was planned for, once rolled forward to a later day
    dose: TaskDose | None = None

    def __post_init__(self) -> None:
        """Check a dose task is in the dose slot."""
        _check_dose_slot(self.dose, self.slot, self.text)

    @property
    def planned(self) -> date:
        """The day it was planned for: its due day once rolled forward, else its day."""
        return self.day if self.due is None else self.due

    def to_record(self) -> Record:
        """Serialise for storage. An occurrence of a repeating task keeps its series id; only a pin is stored."""
        record: Record = {
            "date": self.day.isoformat(),
            "slot": self.slot.value,
            "text": self.text,
            "state": self.status.value,
            "note": self.note,
            "done_at": self.done_at,
        }
        if self.series_id is not None:
            record["series"] = self.series_id
        if self.pinned:
            record["pinned"] = True
        if self.due is not None:
            record["due"] = self.due.isoformat()
        if self.dose is not None:
            record["dose"] = self.dose.to_record()
        return record

    @classmethod
    def from_record(cls, task_id: str, record: Record) -> Task:
        """Read from storage."""
        done_at = record.get("done_at")
        series_id = record.get("series")
        due = record.get("due")
        return cls(
            id=task_id,
            day=date.fromisoformat(str(record["date"])),
            slot=Slot(str(record["slot"])),
            text=str(record["text"]),
            status=TaskStatus(str(record["state"])),
            note=str(record.get("note") or ""),
            done_at=None if done_at is None else str(done_at),
            series_id=None if series_id is None else str(series_id),
            pinned=record.get("pinned") is True,
            due=None if due is None else date.fromisoformat(str(due)),
            dose=TaskDose.from_record(record.get("dose")),
        )

    def finish(self, status: TaskStatus, note: str | None, now: datetime) -> Task:
        """The task completed or skipped now. Only an open task can be."""
        if status is TaskStatus.OPEN:
            raise ValueError("A task finishes as complete or skip")
        if self.status is not TaskStatus.OPEN:
            raise TaskNotOpenError(f"The task {self.text} is already {self.status.value}")
        return replace(self, status=status, note=self.note if note is None else note, done_at=now.isoformat())

    @property
    def is_test(self) -> bool:
        """Whether the task is a water test, whose results are recorded with it."""
        return _TEST.search(self.text) is not None

    def reopen(self) -> Task:
        """The task open again."""
        return replace(self, status=TaskStatus.OPEN, done_at=None)

    def edit(
        self,
        *,
        now: datetime,
        text: str | None = None,
        day: date | None = None,
        slot: Slot | None = None,
        status: TaskStatus | None = None,
        note: str | None = None,
        pinned: bool | None = None,
        dose: TaskDose | None = None,
    ) -> Task:
        """The task with the given fields changed. A new state sets the done time, or clears it when open.

        A dose task's text comes from its dose, so its text changes only with its dose.
        """
        _check_dose_text(self.dose, self.text, text, dose)
        new_status = self.status if status is None else status
        if new_status is self.status:
            done_at = self.done_at
        else:
            done_at = None if new_status is TaskStatus.OPEN else now.isoformat()
        return replace(
            self,
            text=self.text if text is None else text,
            day=self.day if day is None else day,
            slot=self.slot if slot is None else slot,
            status=new_status,
            note=self.note if note is None else note,
            done_at=done_at,
            pinned=self.pinned if pinned is None else pinned,
            dose=self.dose if dose is None else dose,
        )


def occurrence_id(series_id: str, day: date) -> str:
    """The task id of a repeating task's occurrence on a day."""
    return f"{series_id}{OCCURRENCE_SEPARATOR}{day.isoformat()}"


def parse_occurrence_id(task_id: str) -> tuple[str, date] | None:
    """The series id and day of an occurrence's task id, or None when the id is not one."""
    series_id, separator, day = task_id.rpartition(OCCURRENCE_SEPARATOR)
    if not separator or not series_id:
        return None
    try:
        return series_id, date.fromisoformat(day)
    except ValueError:
        return None


@dataclass(frozen=True, slots=True, kw_only=True)
class Series:
    """A repeating task: every N days, or weekly on given weekdays, from a start day to an optional end day."""

    id: str
    start: date
    slot: Slot
    text: str
    note: str = ""
    every_days: int | None = None
    weekdays: tuple[Weekday, ...] = ()
    until: date | None = None
    skipped: tuple[date, ...] = ()
    after: str | None = None  # The repeating task it follows: it moves on when that one does
    dose: TaskDose | None = None

    def __post_init__(self) -> None:
        """Check it repeats one way, ends on or after its start, follows another task, not itself, and is valid.

        A dose is in the dose slot. Weekdays and skipped days are kept sorted.
        """
        _check_dose_slot(self.dose, self.slot, self.text)
        if (self.every_days is None) == (not self.weekdays):
            raise InvalidInputError("A repeating task repeats every some days or on some weekdays, not both")
        if self.every_days is not None and not 1 <= self.every_days <= MAX_EVERY_DAYS:
            raise InvalidInputError(f"A task repeats every 1 to {MAX_EVERY_DAYS} days")
        if self.until is not None and self.until < self.start:
            raise InvalidInputError("A repeating task must end on or after its start")
        if self.after == self.id:
            raise InvalidInputError("A repeating task can't follow itself")
        object.__setattr__(self, "weekdays", tuple(sorted(set(self.weekdays), key=lambda day: day.number)))
        object.__setattr__(self, "skipped", tuple(sorted(set(self.skipped))))

    @property
    def endless(self) -> bool:
        """Whether it repeats with no end day."""
        return self.until is None

    def occurs_on(self, day: date) -> bool:
        """Whether an occurrence falls on the day."""
        if day < self.start or (self.until is not None and day > self.until) or day in self.skipped:
            return False
        if self.every_days is not None:
            return (day - self.start).days % self.every_days == 0
        return any(day.weekday() == weekday.number for weekday in self.weekdays)

    def dates(self, first: date, last: date) -> list[date]:
        """The days of its occurrences from first to last."""
        low = max(first, self.start)
        high = last if self.until is None else min(last, self.until)
        if low > high:
            return []
        if self.every_days is not None:
            offset = -(-(low - self.start).days // self.every_days) * self.every_days
            days = (
                self.start + timedelta(days=step)
                for step in range(offset, (high - self.start).days + 1, self.every_days)
            )
        else:
            days = (low + timedelta(days=step) for step in range((high - low).days + 1))
        return [day for day in days if self.occurs_on(day)]

    def last_day(self) -> date | None:
        """The day of its last occurrence, or None when it never ends or has none left."""
        if self.until is None:
            return None
        if self.every_days is not None:
            day = self.start + timedelta(days=(self.until - self.start).days // self.every_days * self.every_days)
            step = timedelta(days=self.every_days)
        else:
            day, step = self.until, timedelta(days=1)
        while day >= self.start:
            if self.occurs_on(day):
                return day
            day -= step
        return None

    def occurrence(self, day: date) -> Task:
        """Its occurrence on the day, as an open task."""
        return Task(
            id=occurrence_id(self.id, day),
            day=day,
            slot=self.slot,
            text=self.text,
            note=self.note,
            series_id=self.id,
            dose=self.dose,
        )

    def repeat_text(self) -> str:
        """How it repeats, such as every 3 days until 2026-12-31 or every Mon and Thu."""
        if self.every_days is not None:
            text = "every day" if self.every_days == 1 else f"every {self.every_days} days"
        else:
            names = [weekday.value.capitalize() for weekday in self.weekdays]
            text = "every " + (names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}")
        return text if self.until is None else f"{text} until {self.until.isoformat()}"

    def to_record(self) -> Record:
        """Serialise for storage. The task it follows is stored only when it follows one."""
        record: Record = {
            "start": self.start.isoformat(),
            "slot": self.slot.value,
            "text": self.text,
            "note": self.note,
            "every_days": self.every_days,
            "weekdays": [weekday.value for weekday in self.weekdays],
            "until": None if self.until is None else self.until.isoformat(),
            "skipped": [day.isoformat() for day in self.skipped],
        }
        if self.after is not None:
            record["after"] = self.after
        if self.dose is not None:
            record["dose"] = self.dose.to_record()
        return record

    @classmethod
    def from_record(cls, series_id: str, record: Record) -> Series:
        """Read from storage."""
        every_days = record.get("every_days")
        until = record.get("until")
        weekdays = record.get("weekdays")
        skipped = record.get("skipped")
        after = record.get("after")
        return cls(
            id=series_id,
            start=date.fromisoformat(str(record["start"])),
            slot=Slot(str(record["slot"])),
            text=str(record["text"]),
            note=str(record.get("note") or ""),
            every_days=every_days if isinstance(every_days, int) else None,
            weekdays=tuple(Weekday(str(day)) for day in weekdays) if isinstance(weekdays, list) else (),
            until=None if until is None else date.fromisoformat(str(until)),
            skipped=tuple(date.fromisoformat(str(day)) for day in skipped) if isinstance(skipped, list) else (),
            after=None if after is None else str(after),
            dose=TaskDose.from_record(record.get("dose")),
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class TaskEdit:
    """The fields a change to a task gives. None leaves a field as it is.

    endless takes away the end day, and alone the repeating task it follows.
    """

    text: str | None = None
    day: date | None = None
    slot: Slot | None = None
    status: TaskStatus | None = None
    note: str | None = None
    pinned: bool | None = None
    dose: TaskDose | None = None  # A new dose comes with its text and the dose slot
    every_days: int | None = None
    weekdays: tuple[Weekday, ...] | None = None
    until: date | None = None
    endless: bool = False
    after: str | None = None
    alone: bool = False

    @property
    def repeats(self) -> bool:
        """Whether it changes how a repeating task repeats, or the task it follows."""
        return (
            self.every_days is not None
            or self.weekdays is not None
            or self.until is not None
            or self.endless
            or self.after is not None
            or self.alone
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class PlanUpdate:
    """The repeating tasks and tasks a change sets, None to remove, and the history summary."""

    series: tuple[tuple[str, Series | None], ...]
    tasks: tuple[tuple[str, Task | None], ...]
    summary: str


def remove_from_series(series: Series, day: date, scope: Scope, tasks: Iterable[Task]) -> PlanUpdate:
    """Take one occurrence, or it and every later one, out of the plan.

    Changed occurrences that are still open go too. Done ones stay as the record of what was done. Pinned ones
    after the day stay as one-off tasks, because the owner fixed them, and a pinned day refuses to go.
    """
    if scope is Scope.FUTURE:
        _check_not_ended(series, day)
    if scope is Scope.THIS:
        stored = [task.id for task in tasks if task.id == occurrence_id(series.id, day)]
        return PlanUpdate(
            series=((series.id, replace(series, skipped=(*series.skipped, day))),),
            tasks=tuple((task_id, None) for task_id in stored),
            summary=remove_summary(series.occurrence(day)),
        )
    tasks = list(tasks)
    _refuse_pinned(series, tasks, day, day)
    occurrences = _occurrences(series, day, tasks)
    kept = None if not series.dates(series.start, day - timedelta(days=1)) else _end_before(series, day)
    return PlanUpdate(
        series=((series.id, kept),),
        tasks=_stored_changes(occurrences, None),
        summary=f"Remove the repeating task {series.text} from {day.isoformat()}",
    )


def edit_series(series: Series, day: date, tasks: Iterable[Task], edit: TaskEdit, new_id: str) -> PlanUpdate:
    """Change an occurrence and every later one.

    From the first occurrence the series changes in place. From a later one it ends the day before, and a new
    series with new_id starts on the occurrence's day, or on edit.day. Changed occurrences still open from that day
    take the change; days already done stay as they are. Pinned days keep their task, as a one-off task once the
    changed series no longer has their day, and the change refuses to start on or move onto one.
    """
    if edit.status is not None:
        raise InvalidInputError("Mark one occurrence done at a time, not this and future ones")
    if edit.pinned is not None:
        raise InvalidInputError("Pin one occurrence at a time, not this and future ones")
    if edit.every_days is not None and edit.weekdays is not None:
        raise InvalidInputError("A repeating task repeats every some days or on some weekdays, not both")
    _check_not_ended(series, day)
    _check_dose_text(series.dose, series.text, edit.text, edit.dose)
    tasks = list(tasks)
    start = day if edit.day is None else edit.day
    _refuse_pinned(series, tasks, day, start)
    stored = _occurrences(series, day, tasks)
    in_place = not series.dates(series.start, day - timedelta(days=1))
    if not in_place and start < day:
        raise InvalidInputError(
            f"This and later occurrences can't start before {day.isoformat()}: that is the earlier occurrences' part"
        )
    every_days: int | None
    weekdays: tuple[Weekday, ...]
    if edit.every_days is not None:
        every_days, weekdays = edit.every_days, ()
    elif edit.weekdays is not None:
        every_days, weekdays = None, edit.weekdays
    else:
        every_days, weekdays = series.every_days, series.weekdays
    kept = [] if in_place else [planned for task, planned in stored if _keeps(task)]
    changed = Series(
        id=series.id if in_place else new_id,
        start=start,
        slot=series.slot if edit.slot is None else edit.slot,
        text=series.text if edit.text is None else edit.text,
        note=series.note if edit.note is None else edit.note,
        every_days=every_days,
        weekdays=weekdays,
        until=None if edit.endless else series.until if edit.until is None else edit.until,
        after=None if edit.alone else series.after if edit.after is None else edit.after,
        dose=series.dose if edit.dose is None else edit.dose,
        skipped=(
            *(skipped for skipped in series.skipped if skipped >= start),
            *(kept_day for kept_day in kept if kept_day >= start),
        ),
    )
    if start == day and replace(changed, id=series.id, start=series.start, skipped=series.skipped) == series:
        raise NothingToChangeError("The records already look like that")
    if in_place:
        missed = (planned for task, planned in stored if _keeps(task) and not changed.occurs_on(planned))
        changed = replace(changed, skipped=(*changed.skipped, *missed))
    changes: tuple[tuple[str, Series | None], ...] = (
        ((series.id, changed),) if in_place else ((series.id, _end_before(series, day)), (new_id, changed))
    )
    return PlanUpdate(
        series=changes,
        tasks=_stored_changes(stored, changed if in_place else None),
        summary=f"Change the repeating task {changed.text} from {start.isoformat()}",
    )


def _check_not_ended(series: Series, day: date) -> None:
    if series.until is not None and day > series.until:
        raise InvalidInputError(f"The repeating task {series.text} ends on {series.until.isoformat()}, before {day}")


def _end_before(series: Series, day: date) -> Series:
    return replace(
        series, until=day - timedelta(days=1), skipped=tuple(skipped for skipped in series.skipped if skipped < day)
    )


def _occurrences(series: Series, day: date, tasks: Iterable[Task]) -> list[tuple[Task, date]]:
    """Stored occurrences of the series from the day on, by the day they were planned for."""
    found: list[tuple[Task, date]] = []
    for task in tasks:
        parsed = parse_occurrence_id(task.id)
        if task.series_id == series.id and parsed is not None and parsed[0] == series.id and parsed[1] >= day:
            found.append((task, parsed[1]))
    return found


def _keeps(task: Task) -> bool:
    """Whether a change to its series keeps the stored occurrence: it is done, or the owner pinned it."""
    return task.status is not TaskStatus.OPEN or task.pinned


def _refuse_pinned(series: Series, tasks: list[Task], day: date, start: date) -> None:
    """A this-and-later change from the day can't take a pinned occurrence, or move the start onto one.

    The owner fixed it: that is the occurrence planned on the day or the start, or one moved onto a new start.
    """
    for task in tasks:
        parsed = parse_occurrence_id(task.id)
        if parsed is None or task.series_id != series.id or not task.pinned or task.status is not TaskStatus.OPEN:
            continue
        if parsed[1] in (day, start) or (start != day and task.day == start):
            raise InvalidInputError(f"{task.text} on {task.day.isoformat()} is pinned: unpin it first")


def _stored_changes(stored: list[tuple[Task, date]], covering: Series | None) -> tuple[tuple[str, Task | None], ...]:
    """The stored occurrences a change removes, and the pinned ones it turns into one-off tasks.

    Open ones go. Pinned ones stay, part of the series while the covering one still has their day. A detached one
    takes an id that is not an occurrence's, so no later occurrence of the series can take its place.
    """
    changes: list[tuple[str, Task | None]] = []
    for task, planned in stored:
        if not _keeps(task):
            changes.append((task.id, None))
        elif task.status is TaskStatus.OPEN and (covering is None or not covering.occurs_on(planned)):
            detached = detached_id(task.id)
            changes.extend(((task.id, None), (detached, replace(task, id=detached, series_id=None))))
    return tuple(changes)


def detached_id(task_id: str) -> str:
    """The id an occurrence takes once it leaves its series: a one-off task's, never an occurrence's."""
    return task_id.replace(OCCURRENCE_SEPARATOR, DETACHED_SEPARATOR)


@dataclass(frozen=True, slots=True, kw_only=True)
class PlanEvent:
    """An event from another calendar, to import."""

    day: date
    summary: str
    description: str


def task_log_id(task_id: str) -> str:
    """The id of the log event a completed task keeps."""
    return f"{TASK_LOG_PREFIX}{task_id}"


def task_dose_id(task_id: str) -> str:
    """The id of the dose a completed dose task logs."""
    return f"{TASK_DOSE_PREFIX}{task_id}"


def task_log_targets(
    targets: Iterable[tuple[Collection, str, Record | None]],
    current: Callable[[Collection, str], Record | None],
    products: Mapping[str, str],
) -> list[tuple[Collection, str, Record | None]]:
    """The targets with the log records that keep each completed task in the log.

    Completing a task adds its event, editing a completed task updates it and reopening or skipping takes it out.
    A dose task logs its dose the same way, unless the change records a dose itself. products are the products in
    use, by id and name: completing a dose of any other product is refused. A repeating task's occurrence with no
    record of its own counts as open. A new or
    removed task changes nothing, and a target for a log record itself, as in an undo, wins.
    """
    given = list(targets)
    logged = {record_id for collection, record_id, _ in given if collection is Collection.LOG}
    doses_given = any(
        collection is Collection.LOG and after is not None and after.get("kind") == "dose"
        for collection, _, after in given
    )
    records: list[tuple[Collection, str, Record | None]] = []
    for collection, task_id, after in given:
        if collection is not Collection.TASKS or after is None:
            continue
        before = current(collection, task_id)
        if before is None and parse_occurrence_id(task_id) is None:
            continue
        task = Task.from_record(task_id, after)
        was_complete = before is not None and before.get("state") == TaskStatus.COMPLETE.value
        log_id, dose_id = task_log_id(task_id), task_dose_id(task_id)
        if log_id not in logged:
            records.extend(_event_target(task, log_id, current(Collection.LOG, log_id), was_complete))
        # A task that stays complete with the same dose keeps its logged dose, even when its product has gone.
        kept = (
            task.status is TaskStatus.COMPLETE
            and was_complete
            and before is not None
            and before.get("dose") == after.get("dose")
        )
        if dose_id not in logged and not doses_given and not kept:
            records.extend(_dose_target(task, dose_id, current(Collection.LOG, dose_id), was_complete, products))
    return [*given, *records]


def _event_target(
    task: Task, log_id: str, event: Record | None, was_complete: bool
) -> list[tuple[Collection, str, Record | None]]:
    if task.status is TaskStatus.COMPLETE and (event is not None or not was_complete):
        return [(Collection.LOG, log_id, _task_event(task))]
    if task.status is not TaskStatus.COMPLETE and event is not None:
        return [(Collection.LOG, log_id, None)]
    return []


def _dose_target(
    task: Task, dose_id: str, logged: Record | None, was_complete: bool, products: Mapping[str, str]
) -> list[tuple[Collection, str, Record | None]]:
    """A task logs its dose when it completes.

    A task that was already complete only updates a dose it logged, so one whose dose was recorded by hand never
    gets a second.
    """
    dose = task.dose if task.status is TaskStatus.COMPLETE else None
    if dose is not None and (logged is not None or not was_complete):
        product = products.get(dose.product_id)
        if product is None:
            raise InvalidInputError(f"{task.text}: that product is no longer in use, so change the task's dose")
        return [(Collection.LOG, dose_id, _task_dose(task, dose, product))]
    if dose is None and logged is not None:
        return [(Collection.LOG, dose_id, None)]
    return []


def _task_dose(task: Task, dose: TaskDose, product: str) -> Record:
    return {
        "kind": "dose",
        "time": task.done_at or task.day.isoformat(),
        "product_id": dose.product_id,
        "product": product,
        "amount_ml": dose.amount_ml,
        "task_id": task.id,
        "why": None,
        "notes": None,
    }


def _task_event(task: Task) -> Record:
    return {
        "kind": "event",
        "time": task.done_at or task.day.isoformat(),
        "task_id": task.id,
        "tasks": [task.text],
        "water_litres": None,
        "water_change_percent": None,
        "why": None,
        "notes": task.note or None,
    }


def summary_for(task: Task) -> str:
    """The text, with Complete:, Skip: or Missed: in front once done, as in today's calendar."""
    if task.status is TaskStatus.OPEN:
        return task.text
    return f"{task.status.value.capitalize()}: {task.text}"


def title_for(task: Task) -> str:
    """The event title: the summary, with 📌 in front when pinned."""
    return f"{PIN} {summary_for(task)}" if task.pinned else summary_for(task)


def add_summary(task: Task) -> str:
    """The history summary for a new task."""
    return f"Add the task {task.text} on {task.day.isoformat()}"


def change_summary(task: Task, before: Task | None = None) -> str:
    """The history summary for a changed task, naming a pin or unpin when it was one."""
    pin = "pin" if task.pinned else "unpin"
    on = f"the task {task.text} on {task.day.isoformat()}"
    if before is None or before.pinned == task.pinned:
        return f"Change {on}"
    if replace(task, pinned=before.pinned) == before:
        return f"{pin.capitalize()} {on}"
    return f"Change and {pin} {on}"


def remove_summary(task: Task) -> str:
    """The history summary for a removed task."""
    return f"Remove the task {task.text} on {task.day.isoformat()}"


def todo_description(task: Task) -> str | None:
    """The to-do item description: the note, with Skip or Missed in front for a skipped or missed task."""
    if task.status.dropped:
        label = task.status.value.capitalize()
        return f"{label}: {task.note}" if task.note else label
    return task.note or None


def parse_todo_description(description: str | None) -> tuple[bool, str]:
    """Whether a to-do description asks to skip, and the note without the Skip in front."""
    text = (description or "").strip()
    match = _SKIP.match(text)
    if match is None:
        return False, text
    return True, text[match.end() :].strip()


def parse_summary(summary: str) -> tuple[TaskStatus, str]:
    """The state and text from an event title. Complete:, Skip:, Missed: and To do: prefixes ignore case."""
    stripped = summary.strip()
    match = _PREFIX.match(stripped)
    if match is None:
        return TaskStatus.OPEN, stripped
    prefix = match[1].casefold()
    status = TaskStatus.OPEN if prefix == "to do" else TaskStatus(prefix)
    return status, stripped[match.end() :].strip()


def parse_title(summary: str) -> tuple[TaskStatus, bool, str]:
    """The state, whether it is pinned and the text from an event title. 📌 may come before or after the prefix."""
    stripped = summary.strip()
    lead = _PIN_MARK.match(stripped)
    status, text = parse_summary(stripped if lead is None else stripped[lead.end() :])
    after = _PIN_MARK.match(text)
    return status, lead is not None or after is not None, text if after is None else text[after.end() :].strip()


def split_tasks(text: str) -> list[str]:
    """The tasks in an event title that lists several, split on comma and space."""
    return [part.strip() for part in text.split(TASK_SEPARATOR) if part.strip()]


def plan_tasks(tasks: Mapping[str, Record], series: Mapping[str, Record], first: date, last: date) -> list[Task]:
    """Every stored task, and the repeating tasks' occurrences from first to last.

    A stored task with an occurrence's id is that occurrence changed, done or moved, and takes its place.
    """
    stored = {task_id: Task.from_record(task_id, record) for task_id, record in tasks.items()}
    occurrences = [
        occurrence
        for found in (Series.from_record(series_id, record) for series_id, record in series.items())
        for day in found.dates(first, last)
        if (occurrence := found.occurrence(day)).id not in stored
    ]
    return [*stored.values(), *occurrences]


def tasks_due(tasks: Iterable[Task], day: date, slot: Slot) -> list[Task]:
    """Open tasks for a day and slot."""
    return [task for task in tasks if task.status is TaskStatus.OPEN and task.day == day and task.slot is slot]


def tasks_open_on(tasks: Iterable[Task], day: date, reminders: Reminders) -> list[Task]:
    """Open tasks for a day, in plan order."""
    return sort_tasks(
        (task for task in tasks if task.status is TaskStatus.OPEN and task.day == day), lambda _: reminders
    )


def roll_forward(
    tasks: Iterable[Task], series: Mapping[str, Series], today: date, now: datetime, tested: Iterable[datetime] = ()
) -> list[Task]:
    """Each open task from before today, moved to today, missed or done. A moved task keeps the day it was due.

    A late test task is complete when the tank was tested, at a local time in tested, on or after the day it was
    due: the first such test is when it was done. Any other task is missed once it comes round again: its repeating
    task has an occurrence after the day it was due, up to today, or a task with the same text is planned today. So
    no task shows twice, no dose doubles and no test is asked for again.
    """
    listed = list(tasks)
    tests = sorted(tested)
    planned_today = {_same_task(task.text) for task in listed if task.day == today and not task.status.dropped}
    late = sorted(
        (task for task in listed if task.status is TaskStatus.OPEN and task.day < today),
        key=lambda task: (task.planned, task.id),
    )
    changed: list[Task] = []
    for task in late:
        done = next((moment for moment in tests if moment.date() >= task.planned), None) if task.is_test else None
        if done is not None:
            changed.append(task.finish(TaskStatus.COMPLETE, None, done))
            continue
        repeat = None if task.series_id is None else series.get(task.series_id)
        again = repeat is not None and bool(repeat.dates(task.planned + timedelta(days=1), today))
        key = _same_task(task.text)
        if again or key in planned_today:
            changed.append(task.edit(now=now, status=TaskStatus.MISSED))
            continue
        planned_today.add(key)
        changed.append(replace(task, day=today, due=task.planned))
    return changed


def roll_summary(changed: Iterable[Task]) -> str:
    """The history summary for rolling late tasks forward."""
    listed = list(changed)
    moved = [task.text for task in listed if task.status is TaskStatus.OPEN]
    missed = [task.text for task in listed if task.status is TaskStatus.MISSED]
    tested = [task.text for task in listed if task.status is TaskStatus.COMPLETE]
    parts = [f"Move {', '.join(moved)} to today"] if moved else []
    parts.extend([f"Miss {', '.join(missed)}"] if missed else [])
    parts.extend([f"Complete {', '.join(tested)} from the tests logged"] if tested else [])
    return "; ".join(parts)


def _same_task(text: str) -> str:
    return " ".join(text.split()).casefold()


def shift_series(series: Series, planned: date, done: date) -> Series | None:
    """The repeating task after its occurrence for the planned day was done late, on the done day. None: no change.

    Every N days counts again from the done day. Weekly keeps its weekdays and drops the next occurrence when it
    comes less than half its usual gap after the done day, so two never land close together.
    """
    if done <= planned:
        return None
    if series.every_days is not None:
        start = done + timedelta(days=series.every_days)
        if series.until is None or start <= series.until:
            return replace(series, start=start, skipped=tuple(day for day in series.skipped if day >= start))
        left = series.dates(done + timedelta(days=1), series.until)
        return replace(series, skipped=(*series.skipped, *left)) if left else None
    upcoming = series.dates(done + timedelta(days=1), done + timedelta(days=DAYS_IN_WEEK))
    close = list(itertools.takewhile(lambda day: (day - done).days * 2 < _weekday_gap(series, day), upcoming))
    return replace(series, skipped=(*series.skipped, *close)) if close else None


def _weekday_gap(series: Series, day: date) -> int:
    """The usual days to day from the series' weekday before it, 7 when it has one weekday."""
    return min((day.weekday() - weekday.number - 1) % DAYS_IN_WEEK + 1 for weekday in series.weekdays)


def series_shift_targets(
    targets: Iterable[tuple[Collection, str, Record | None]],
    current: Callable[[Collection, str], Record | None],
    series: Mapping[str, Record],
    today: date,
    tz: tzinfo = UTC,
) -> list[tuple[Collection, str, Record | None]]:
    """The targets with each repeating task that completing a late occurrence moves on, as shift_series says.

    The day it was done is its done time's day in tz, or today when that is later or it has none. Only a task that
    turns complete in the change counts. A target for the repeating task itself wins. The
    repeating tasks that follow a moved one, from series by id, move on with it, as though their occurrence for
    the same planned day was done that day too, and so on down the chain. One with no occurrence that day stays.
    """
    given = list(targets)
    named = {record_id for collection, record_id, _ in given if collection is Collection.SERIES}
    shifted: dict[str, Series] = {}
    for collection, task_id, after in given:
        if collection is not Collection.TASKS or after is None or after.get("state") != TaskStatus.COMPLETE.value:
            continue
        before = current(collection, task_id)
        task = Task.from_record(task_id, after)
        if (before is not None and before.get("state") == TaskStatus.COMPLETE.value) or task.series_id is None:
            continue
        record = current(Collection.SERIES, task.series_id)
        if task.series_id in named or record is None:
            continue
        found = shifted.get(task.series_id) or Series.from_record(task.series_id, record)
        done = today if task.done_at is None else min(today, datetime.fromisoformat(task.done_at).astimezone(tz).date())
        moved = shift_series(found, task.planned, done)
        if moved is not None:
            shifted[task.series_id] = moved
            for follower in _followers(task.series_id, series):
                lagging = shifted.get(follower) or Series.from_record(follower, series[follower])
                if follower in named or not lagging.dates(task.planned, task.planned):
                    continue
                if (moved_on := shift_series(lagging, task.planned, done)) is not None:
                    shifted[follower] = moved_on
    return [*given, *((Collection.SERIES, series_id, found.to_record()) for series_id, found in shifted.items())]


def _followers(leader: str, series: Mapping[str, Record]) -> list[str]:
    """The ids of the repeating tasks that follow the leader, and those that follow them, nearest first."""
    found: list[str] = []
    seen, leaders = {leader}, [leader]
    while leaders:
        current = leaders.pop(0)
        for series_id, record in series.items():
            if series_id not in seen and record.get("after") == current:
                seen.add(series_id)
                found.append(series_id)
                leaders.append(series_id)
    return found


def followers_targets(update: PlanUpdate, series: Mapping[str, Record]) -> list[Series]:
    """The repeating tasks that follow one the update ends and starts again under a new id, moved to the new one.

    A split keeps the old id for the earlier part, so its followers would follow a task that has stopped.
    """
    set_ids = {series_id for series_id, _ in update.series}
    renamed = {
        old: new
        for old, kept in update.series
        for new, started in update.series
        if kept is not None and started is not None and new != old and new not in series and old in series
    }
    return [
        replace(Series.from_record(series_id, record), after=renamed[after])
        for series_id, record in series.items()
        if series_id not in set_ids and isinstance(after := record.get("after"), str) and after in renamed
    ]


def sort_tasks(tasks: Iterable[Task], reminders_on: Callable[[date], Reminders]) -> list[Task]:
    """Tasks by day, then that day's slot time, then text."""
    return sorted(tasks, key=lambda task: (task.day, reminders_on(task.day).slot_time(task.slot), task.text, task.id))


def action_for(status: TaskStatus, task_id: str) -> str:
    """The notification action that completes or skips a task."""
    if status is TaskStatus.OPEN:
        raise ValueError("An action is complete or skip")
    return f"{ACTION_PREFIX}{status.value.upper()}|{task_id}"


def parse_action(action: str) -> tuple[TaskStatus, str] | None:
    """The state and task id from a notification action, or None when it is not TankKeeper's."""
    name, _, task_id = action.partition("|")
    for status in (TaskStatus.COMPLETE, TaskStatus.SKIP):
        if name == f"{ACTION_PREFIX}{status.value.upper()}" and task_id:
            return status, task_id
    return None


def import_tasks(existing: Iterable[Task], events: Iterable[PlanEvent], new_id: Callable[[], str]) -> list[Task]:
    """To-dos from another calendar's events, keeping Complete:, Skip: and 📌. Tasks already planned are left out.

    A calendar event is only text, so an imported dose is a to-do: give it its product and amount to make it a dose.
    """
    seen = {(task.day, task.text.casefold()) for task in existing}
    imported: list[Task] = []
    for event in events:
        status, pinned, text = parse_title(event.summary)
        for part in split_tasks(text):
            key = (event.day, part.casefold())
            if key in seen:
                continue
            seen.add(key)
            imported.append(
                Task(
                    id=new_id(),
                    day=event.day,
                    slot=Slot.TASK,
                    text=part,
                    status=status,
                    note=event.description,
                    pinned=pinned,
                )
            )
    return imported


def _names_or(value: JsonValue, default: tuple[str, ...]) -> tuple[str, ...]:
    return tuple(str(item) for item in value) if isinstance(value, list) else default


def _time_or(value: JsonValue, default: time) -> time:
    return default if value is None else parse_time(str(value))
