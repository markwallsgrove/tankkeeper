"""Filters: their media and fittings, when each needs care, and what a check records.

Care is due a number of days after it was last done, or after the filter was set up. No Home Assistant imports.
"""

from collections.abc import Iterable
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from enum import StrEnum
import re

from .domain import InvalidInputError, JsonValue, Record
from .plan import TASK_SEPARATOR, Slot, Task

MAX_DAYS = 730
CARE_TASK_PREFIX = "care-"
_CARE_DAY = "%Y%m%d"
_SLUG = re.compile(r"[^a-z0-9]+")


class FilterType(StrEnum):
    """What kind of filter it is."""

    CANISTER = "canister"
    HANG_ON = "hang_on"
    INTERNAL = "internal"
    SPONGE = "sponge"
    SUMP = "sump"
    OTHER = "other"


class MediaKind(StrEnum):
    """What a medium does."""

    MECHANICAL = "mechanical"
    CHEMICAL = "chemical"
    BIOLOGICAL = "biological"
    OTHER = "other"


class Care(StrEnum):
    """What the owner does: inspect and service a filter, clean and replace a medium, clean a fitting."""

    INSPECT = "inspect"
    SERVICE = "service"
    CLEAN = "clean"
    REPLACE = "replace"


FILTER_CARE = (Care.INSPECT, Care.SERVICE)
MEDIA_CARE = (Care.CLEAN, Care.REPLACE)
CARE_VERBS = {Care.INSPECT: "Inspect", Care.SERVICE: "Service", Care.CLEAN: "Clean", Care.REPLACE: "Replace"}


class Flow(StrEnum):
    """How the outflow looked at a check."""

    NORMAL = "normal"
    WEAKER = "weaker"
    WEAK = "weak"


class Due(StrEnum):
    """Where one care item stands. Held is biological media while the tank cycles."""

    OK = "ok"
    DUE = "due"
    LATE = "late"
    HELD = "held"


@dataclass(frozen=True, slots=True, kw_only=True)
class Interval:
    """When care is due (watch_days) and when it is late (act_days), counted from the last time it was done."""

    watch_days: int
    act_days: int
    note: str | None = None

    def check(self, what: str) -> None:
        """Refuse days out of range, or act before watch."""
        if not 1 <= self.watch_days <= MAX_DAYS or not 1 <= self.act_days <= MAX_DAYS:
            raise InvalidInputError(f"{what}: days must be 1 to {MAX_DAYS}")
        if self.act_days < self.watch_days:
            raise InvalidInputError(f"{what}: act_days must not be under watch_days")

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {"watch_days": self.watch_days, "act_days": self.act_days, "note": self.note}

    @classmethod
    def from_json(cls, data: JsonValue) -> Interval | None:
        """Read from storage. None is no interval."""
        if data is None:
            return None
        record = _record(data)
        note = record.get("note")
        return cls(
            watch_days=_int(record["watch_days"]),
            act_days=_int(record["act_days"]),
            note=None if note is None else _str(note),
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class Media:
    """One medium in a filter, with its own care."""

    id: str
    name: str
    kind: MediaKind
    clean: Interval | None = None
    replace: Interval | None = None
    cleaned: date | None = None
    replaced: date | None = None

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {
            "id": self.id,
            "name": self.name,
            "kind": self.kind.value,
            "clean": None if self.clean is None else self.clean.to_json(),
            "replace": None if self.replace is None else self.replace.to_json(),
            "cleaned": _iso(self.cleaned),
            "replaced": _iso(self.replaced),
        }

    @classmethod
    def from_json(cls, data: JsonValue) -> Media:
        """Read from storage."""
        record = _record(data)
        return cls(
            id=_str(record["id"]),
            name=_str(record["name"]),
            kind=MediaKind(_str(record["kind"])),
            clean=Interval.from_json(record.get("clean")),
            replace=Interval.from_json(record.get("replace")),
            cleaned=_date(record.get("cleaned")),
            replaced=_date(record.get("replaced")),
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class Fitting:
    """A part outside the canister, such as a spray bar, intake strainer or hose, that is cleaned now and then."""

    id: str
    name: str
    clean: Interval | None = None
    cleaned: date | None = None

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {
            "id": self.id,
            "name": self.name,
            "clean": None if self.clean is None else self.clean.to_json(),
            "cleaned": _iso(self.cleaned),
        }

    @classmethod
    def from_json(cls, data: JsonValue) -> Fitting:
        """Read from storage."""
        record = _record(data)
        return cls(
            id=_str(record["id"]),
            name=_str(record["name"]),
            clean=Interval.from_json(record.get("clean")),
            cleaned=_date(record.get("cleaned")),
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class Filter:
    """A filter on the tank. A tank can have none, one or many."""

    id: str
    name: str
    type: FilterType
    set_up: date
    flow_lph: int | None = None
    inspect: Interval | None = None
    service: Interval | None = None
    inspected: date | None = None
    serviced: date | None = None
    flow: Flow | None = None
    media: tuple[Media, ...] = ()
    fittings: tuple[Fitting, ...] = ()
    notes: str = ""
    removed: date | None = None

    @property
    def active(self) -> bool:
        """Whether the filter has not been removed."""
        return self.removed is None

    def medium(self, media_id: str) -> Media:
        """One medium, or InvalidInputError."""
        for media in self.media:
            if media.id == media_id:
                return media
        raise InvalidInputError(f"{self.name} has no medium {media_id}")

    def fitting(self, fitting_id: str) -> Fitting:
        """One fitting, or InvalidInputError."""
        for fitting in self.fittings:
            if fitting.id == fitting_id:
                return fitting
        raise InvalidInputError(f"{self.name} has no fitting {fitting_id}")

    def check(self) -> None:
        """Refuse a filter with no name, a bad interval, or a medium or fitting given twice."""
        if not self.name.strip():
            raise InvalidInputError("Give the filter a name")
        if self.flow_lph is not None and self.flow_lph <= 0:
            raise InvalidInputError("flow_lph must be above 0")
        for care, interval in ((Care.INSPECT, self.inspect), (Care.SERVICE, self.service)):
            if interval is not None:
                interval.check(f"{self.name} {care.value}")
        ids = [media.id for media in self.media]
        if len(ids) != len(set(ids)):
            raise InvalidInputError("Each medium needs its own id")
        for media in self.media:
            if not media.name.strip():
                raise InvalidInputError("Give each medium a name")
            for care, interval in ((Care.CLEAN, media.clean), (Care.REPLACE, media.replace)):
                if interval is not None:
                    interval.check(f"{media.name} {care.value}")
        self._check_fittings()

    def _check_fittings(self) -> None:
        ids = [fitting.id for fitting in self.fittings]
        if len(ids) != len(set(ids)):
            raise InvalidInputError("Each fitting needs its own id")
        for fitting in self.fittings:
            if not fitting.name.strip():
                raise InvalidInputError("Give each fitting a name")
            if fitting.clean is not None:
                fitting.clean.check(f"{fitting.name} {Care.CLEAN.value}")

    def to_record(self) -> Record:
        """Serialise for storage."""
        return {
            "name": self.name,
            "type": self.type.value,
            "set_up": self.set_up.isoformat(),
            "flow_lph": self.flow_lph,
            "inspect": None if self.inspect is None else self.inspect.to_json(),
            "service": None if self.service is None else self.service.to_json(),
            "inspected": _iso(self.inspected),
            "serviced": _iso(self.serviced),
            "flow": None if self.flow is None else self.flow.value,
            "media": [media.to_json() for media in self.media],
            "fittings": [fitting.to_json() for fitting in self.fittings],
            "notes": self.notes,
            "removed": _iso(self.removed),
        }

    @classmethod
    def from_record(cls, filter_id: str, record: Record) -> Filter:
        """Read from storage."""
        flow = record.get("flow")
        flow_lph = record.get("flow_lph")
        set_up = _date(record["set_up"])
        if set_up is None:
            raise InvalidInputError("A filter needs its set-up date")
        return cls(
            id=filter_id,
            name=_str(record["name"]),
            type=FilterType(_str(record["type"])),
            set_up=set_up,
            flow_lph=None if flow_lph is None else _int(flow_lph),
            inspect=Interval.from_json(record.get("inspect")),
            service=Interval.from_json(record.get("service")),
            inspected=_date(record.get("inspected")),
            serviced=_date(record.get("serviced")),
            flow=None if flow is None else Flow(_str(flow)),
            media=tuple(Media.from_json(item) for item in _list(record.get("media", []))),
            fittings=tuple(Fitting.from_json(item) for item in _list(record.get("fittings", []))),
            notes=_str(record.get("notes", "")),
            removed=_date(record.get("removed")),
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class CareItem:
    """One care item of a filter, and where it stands on a day."""

    filter_id: str
    filter_name: str
    media_id: str | None
    fitting_id: str | None
    name: str
    care: Care
    interval: Interval
    last: date
    due: Due

    @property
    def due_on(self) -> date:
        """The day the care is due."""
        return self.last + timedelta(days=self.interval.watch_days)

    @property
    def late_on(self) -> date:
        """The day the care is late."""
        return self.last + timedelta(days=self.interval.act_days)

    @property
    def text(self) -> str:
        """What to do, such as Replace Carbon bag."""
        return f"{CARE_VERBS[self.care]} {self.name}"

    def to_json(self, today: date) -> Record:
        """Serialise for tools and the panel."""
        return {
            "filter_id": self.filter_id,
            "media_id": self.media_id,
            "fitting_id": self.fitting_id,
            "name": self.name,
            "care": self.care.value,
            "text": self.text,
            "last": self.last.isoformat(),
            "due_on": self.due_on.isoformat(),
            "late_on": self.late_on.isoformat(),
            "days": (today - self.last).days,
            "watch_days": self.interval.watch_days,
            "act_days": self.interval.act_days,
            "note": self.interval.note,
            "due": self.due.value,
        }


@dataclass(frozen=True, slots=True, kw_only=True)
class Done:
    """One care item done at a check: the filter's own care, a medium's (media_id) or a fitting's (fitting_id)."""

    care: Care
    media_id: str | None = None
    fitting_id: str | None = None

    def to_json(self) -> Record:
        """Serialise for the log. fitting_id is left out for the filter's and media's care, as before fittings."""
        record: Record = {"care": self.care.value, "media_id": self.media_id}
        if self.fitting_id is not None:
            record["fitting_id"] = self.fitting_id
        return record


def care_items(filter_: Filter, today: date, *, cycling: bool) -> list[CareItem]:
    """Every care item with an interval, soonest due first. Biological media cleaning is held while cycling."""
    items = [
        _item(
            filter_,
            media_id=None,
            fitting_id=None,
            name=filter_.name,
            care=care,
            interval=interval,
            last=last,
            today=today,
            held=False,
        )
        for care, interval, last in (
            (Care.INSPECT, filter_.inspect, _latest(filter_.inspected, filter_.serviced, filter_.set_up)),
            (Care.SERVICE, filter_.service, _latest(filter_.serviced, filter_.set_up)),
        )
        if interval is not None
    ]
    for media in filter_.media:
        held = cycling and media.kind is MediaKind.BIOLOGICAL
        if media.clean is not None:
            last = _latest(media.cleaned, media.replaced, filter_.set_up)
            items.append(
                _item(
                    filter_,
                    media_id=media.id,
                    fitting_id=None,
                    name=media.name,
                    care=Care.CLEAN,
                    interval=media.clean,
                    last=last,
                    today=today,
                    held=held,
                )
            )
        if media.replace is not None:
            last = _latest(media.replaced, filter_.set_up)
            items.append(
                _item(
                    filter_,
                    media_id=media.id,
                    fitting_id=None,
                    name=media.name,
                    care=Care.REPLACE,
                    interval=media.replace,
                    last=last,
                    today=today,
                    held=held,
                )
            )
    items.extend(
        _item(
            filter_,
            media_id=None,
            fitting_id=fitting.id,
            name=fitting.name,
            care=Care.CLEAN,
            interval=fitting.clean,
            last=_latest(fitting.cleaned, filter_.set_up),
            today=today,
            held=False,
        )
        for fitting in filter_.fittings
        if fitting.clean is not None
    )
    return sorted(items, key=lambda item: item.due_on)


def care_due_on(filter_: Filter, day: date, *, cycling: bool) -> list[CareItem]:
    """The care items of a filter due on a day. Held care is left out."""
    return [
        item for item in care_items(filter_, day, cycling=cycling) if item.due is not Due.HELD and item.due_on == day
    ]


def care_task_id(filter_id: str, day: date) -> str:
    """The task id of a filter's care due on a day."""
    return f"{CARE_TASK_PREFIX}{filter_id}-{day.strftime(_CARE_DAY)}"


def parse_care_task_id(task_id: str) -> tuple[str, date] | None:
    """The filter id and day of a care task's id, or None when the id is not one."""
    if not task_id.startswith(CARE_TASK_PREFIX):
        return None
    filter_id, _, day = task_id.removeprefix(CARE_TASK_PREFIX).rpartition("-")
    try:
        return (filter_id, datetime.strptime(day, _CARE_DAY).date()) if filter_id else None
    except ValueError:
        return None


def care_tasks(filters: Iterable[Filter], last: date, *, cycling: bool, today: date | None = None) -> list[Task]:
    """A task for each day up to the last one that a filter has care due. Held care makes no task.

    The tasks are not stored: recording the care moves its due day, so the task moves with it. Given today, care
    due before it shows on today and keeps its due day, as a late task rolled forward does. Its id keeps the due day.
    """
    tasks: list[Task] = []
    listed = list(filters)
    for filter_ in listed:
        name = filter_.name if len(listed) > 1 else "Filter"
        items = [item for item in care_items(filter_, last, cycling=cycling) if item.due is not Due.HELD]
        for day in sorted({item.due_on for item in items if item.due_on <= last}):
            due = [item for item in items if item.due_on == day]
            text = f"{name}: {care_task_text(due)}"
            shown = day if today is None else max(day, today)
            tasks.append(
                Task(
                    id=care_task_id(filter_.id, day),
                    day=shown,
                    slot=Slot.TASK,
                    text=text,
                    due=day if shown != day else None,
                )
            )
    return tasks


def care_task_text(due: Iterable[CareItem]) -> str:
    """The care of a task in short, such as inspect, clean 3 media: two or more media are counted, not named."""
    by_verb: dict[Care, list[CareItem]] = {}
    for item in due:
        by_verb.setdefault(item.care, []).append(item)
    parts: list[str] = []
    for care, items in sorted(by_verb.items(), key=lambda pair: list(CARE_VERBS).index(pair[0])):
        verb = CARE_VERBS[care].lower()
        media = [item.name for item in items if item.media_id is not None]
        if any(item.media_id is None and item.fitting_id is None for item in items):
            parts.append(verb)
        parts.extend(f"{verb} {item.name}" for item in items if item.fitting_id is not None)
        if len(media) == 1:
            parts.append(f"{verb} {media[0]}")
        elif media:
            parts.append(f"{verb} {len(media)} media")
    return TASK_SEPARATOR.join(parts)


def record_check(filter_: Filter, day: date, done: Iterable[Done], flow: Flow | None) -> Filter:
    """The filter after a check on a day: the care done moves its last date, and the flow is kept."""
    changed = filter_
    for item in done:
        if item.fitting_id is not None:
            changed = _fitting_cleaned(changed, item.fitting_id, item, day)
            continue
        if item.media_id is None:
            if item.care not in FILTER_CARE:
                raise InvalidInputError(f"{item.care.value} needs a media_id")
            changed = replace(changed, inspected=day) if item.care is Care.INSPECT else replace(changed, serviced=day)
            continue
        if item.care not in MEDIA_CARE:
            raise InvalidInputError(f"{item.care.value} is for the filter, not a medium")
        media = changed.medium(item.media_id)
        updated = replace(media, cleaned=day) if item.care is Care.CLEAN else replace(media, replaced=day)
        changed = replace(changed, media=tuple(updated if old.id == media.id else old for old in changed.media))
    if flow is not None:
        changed = replace(changed, flow=flow, inspected=day)
    return changed


def _fitting_cleaned(filter_: Filter, fitting_id: str, item: Done, day: date) -> Filter:
    """The filter with one fitting cleaned on a day."""
    if item.media_id is not None:
        raise InvalidInputError("Give a media_id or a fitting_id, not both")
    if item.care is not Care.CLEAN:
        raise InvalidInputError(f"A fitting is cleaned, not given {item.care.value}")
    fitting = replace(filter_.fitting(fitting_id), cleaned=day)
    return replace(filter_, fittings=tuple(fitting if old.id == fitting.id else old for old in filter_.fittings))


def disturbed(filter_: Filter) -> date | None:
    """The last day the bacteria were disturbed: a service, or biological media cleaned or replaced."""
    days = [filter_.serviced]
    for media in filter_.media:
        if media.kind is MediaKind.BIOLOGICAL:
            days.extend((media.cleaned, media.replaced))
    known = [day for day in days if day is not None]
    return max(known, default=None)


def media_id_for(name: str, taken: Iterable[str]) -> str:
    """A short id from a medium's or fitting's name, unique within its filter."""
    base = _SLUG.sub("_", name.lower()).strip("_") or "media"
    used = set(taken)
    candidate = base
    number = 2
    while candidate in used:
        candidate = f"{base}_{number}"
        number += 1
    return candidate


def check_summary(filter_: Filter, done: Iterable[Done], flow: Flow | None) -> str:
    """The log line for a check, such as AquaManta EFX 400: Clean Sponge, flow weaker."""
    parts = [f"{CARE_VERBS[item.care]} {_done_name(filter_, item)}" for item in done]
    if flow is not None:
        parts.append(f"flow {flow.value}")
    return f"{filter_.name}: {', '.join(parts) or 'checked'}"


def _done_name(filter_: Filter, item: Done) -> str:
    if item.fitting_id is not None:
        return filter_.fitting(item.fitting_id).name
    return filter_.name if item.media_id is None else filter_.medium(item.media_id).name


def _item(
    filter_: Filter,
    *,
    media_id: str | None,
    fitting_id: str | None,
    name: str,
    care: Care,
    interval: Interval,
    last: date,
    today: date,
    held: bool,
) -> CareItem:
    days = (today - last).days
    if held and care is Care.CLEAN:
        due = Due.HELD
    elif days >= interval.act_days:
        due = Due.LATE
    elif days >= interval.watch_days:
        due = Due.DUE
    else:
        due = Due.OK
    return CareItem(
        filter_id=filter_.id,
        filter_name=filter_.name,
        media_id=media_id,
        fitting_id=fitting_id,
        name=name,
        care=care,
        interval=interval,
        last=last,
        due=due,
    )


def _latest(*days: date | None) -> date:
    return max(day for day in days if day is not None)


def _iso(day: date | None) -> str | None:
    return None if day is None else day.isoformat()


def _date(value: JsonValue) -> date | None:
    return None if value is None else date.fromisoformat(_str(value))


def _str(value: JsonValue) -> str:
    if not isinstance(value, str):
        raise TypeError(f"Expected a string, got {value!r}")
    return value


def _int(value: JsonValue) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise TypeError(f"Expected an integer, got {value!r}")
    return value


def _list(value: JsonValue) -> list[JsonValue]:
    if not isinstance(value, list):
        raise TypeError(f"Expected a list, got {value!r}")
    return value


def _record(value: JsonValue) -> Record:
    if not isinstance(value, dict):
        raise TypeError(f"Expected an object, got {value!r}")
    return value
