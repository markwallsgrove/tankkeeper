"""Camera settings and photo checks.

A photo check is one photo of the tank and what Claude saw in it. A check that found an issue stays open until the
owner accepts it, rejects it or says it is not a problem.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta, tzinfo
from enum import StrEnum
import io
import math
from pathlib import Path
import re
from typing import cast

from homeassistant.core import HomeAssistant
from PIL import Image

from .const import DOMAIN
from .domain import InvalidInputError, JsonValue, Record
from .plan import Weekday, format_time, parse_time

CAMERA_ID = "camera"
CAMERA_DOMAIN = "camera"
MAX_KEEP_DAYS = 365
MAX_CHECKS = 200
MAX_DISMISSED = 50
MAX_TEXT = 500
# A check compares with the latest check of each of this many days, today included.
TREND_DAYS = 7
PHOTO_PATH = f"/api/{DOMAIN}/photos"
AREAS = ("water", "algae", "plants", "fish", "level")
IMAGE_TYPES = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif"}
# Claude reads an image of up to about 1.15 megapixels without scaling it down: 1092 pixels each way.
TILE = 1092
TILE_OVERLAP = TILE * 3 // 20
# A bigger frame is scaled down to this long edge before it is cut, so a check sends at most 16 tiles.
MAX_FRAME = 3840
_PHOTO_ID = re.compile(r"[0-9A-HJKMNP-TV-Z]{26}")


class CheckReason(StrEnum):
    """What started a photo check."""

    DAILY = "daily"
    TEST = "test"
    MANUAL = "manual"
    CHAT = "chat"
    AREA = "area"
    THOROUGH = "thorough"


class Trend(StrEnum):
    """How an area changed since the recent checks. Same means a problem in it is still there."""

    BETTER = "better"
    SAME = "same"
    WORSE = "worse"


TRENDS = frozenset(trend.value for trend in Trend)


class Status(StrEnum):
    """How an area looks in a photo: good, with a problem, or out of view."""

    GOOD = "good"
    PROBLEM = "problem"
    UNSEEN = "unseen"


STATUSES = frozenset(status.value for status in Status)


class IssueState(StrEnum):
    """Where an issue the camera found is: open until the owner answers it."""

    OPEN = "open"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    DISMISSED = "dismissed"


@dataclass(frozen=True, slots=True, kw_only=True)
class CameraSettings:
    """The camera, when it checks, alerts, how long photos are kept and which health checks Claude makes.

    On the thorough_days, the daily check is a thorough check.
    """

    camera: str | None = None
    check_time: time | None = time(14)
    after_test: bool = False
    alerts: bool = True
    keep_days: int = 30
    check_plants: bool = True
    check_fish: bool = True
    thorough_days: tuple[Weekday, ...] = ()

    def __post_init__(self) -> None:
        """Keep the thorough days once each, in week order."""
        object.__setattr__(self, "thorough_days", tuple(sorted(set(self.thorough_days), key=lambda day: day.number)))

    def to_json(self) -> Record:
        """Serialise for storage and tools."""
        return {
            "camera": self.camera,
            "check_time": None if self.check_time is None else format_time(self.check_time),
            "after_test": self.after_test,
            "alerts": self.alerts,
            "keep_days": self.keep_days,
            "check_plants": self.check_plants,
            "check_fish": self.check_fish,
            "thorough_days": [day.value for day in self.thorough_days],
        }

    @classmethod
    def from_json(cls, data: Record | None) -> CameraSettings:
        """Read from storage. Missing settings take their defaults."""
        stored = data or {}
        default = cls()
        camera = stored.get("camera")
        check_time = stored.get("check_time", format_time(time(14)))
        keep_days = stored.get("keep_days")
        days = stored.get("thorough_days")
        return cls(
            camera=camera if isinstance(camera, str) and camera else None,
            check_time=parse_time(check_time) if isinstance(check_time, str) else None,
            after_test=stored.get("after_test") is True,
            alerts=stored.get("alerts", default.alerts) is not False,
            keep_days=keep_days if isinstance(keep_days, int) else default.keep_days,
            check_plants=stored.get("check_plants") is not False,
            check_fish=stored.get("check_fish") is not False,
            thorough_days=tuple(Weekday(day) for day in days if isinstance(day, str) and day in list(Weekday))
            if isinstance(days, list)
            else (),
        )


def check_camera(hass: HomeAssistant, settings: CameraSettings) -> None:
    """Raise InvalidInputError unless the camera exists and photos are kept for 1 to MAX_KEEP_DAYS days."""
    if settings.camera is not None and (
        not settings.camera.startswith(f"{CAMERA_DOMAIN}.") or hass.states.get(settings.camera) is None
    ):
        raise InvalidInputError(f"No camera entity {settings.camera}")
    if not 1 <= settings.keep_days <= MAX_KEEP_DAYS:
        raise InvalidInputError(f"Photos are kept for 1 to {MAX_KEEP_DAYS} days")


@dataclass(frozen=True, slots=True, kw_only=True)
class Area:
    """A box on the camera's frame, in fractions of its width and height from the top left."""

    x: float
    y: float
    width: float
    height: float

    def to_json(self) -> Record:
        """Serialise for storage and tools."""
        return {"x": self.x, "y": self.y, "width": self.width, "height": self.height}

    @classmethod
    def from_json(cls, data: JsonValue) -> Area | None:
        """Read from storage, or None when it is not a box."""
        if not isinstance(data, dict):
            return None
        values = [data.get(key) for key in ("x", "y", "width", "height")]
        if not all(isinstance(value, int | float) and not isinstance(value, bool) for value in values):
            return None
        x, y, width, height = (float(cast(float, value)) for value in values)
        return cls(x=x, y=y, width=width, height=height)

    def box(self, width: int, height: int) -> tuple[int, int, int, int]:
        """The box in pixels on a frame of this size: left, top, right and bottom, at least one pixel each way."""
        left = min(width - 1, int(self.x * width))
        top = min(height - 1, int(self.y * height))
        right = max(left + 1, min(width, round((self.x + self.width) * width)))
        bottom = max(top + 1, min(height, round((self.y + self.height) * height)))
        return left, top, right, bottom


@dataclass(frozen=True, slots=True, kw_only=True)
class PhotoCheck:
    """One photo of the tank and what Claude saw in it.

    content_type is None when no photo is kept: it was not taken, or it is older than the camera keeps photos.
    asked says whether Claude was asked, which counts toward the daily cap. state is None when there is no issue.
    area is the box the photo was cut from, and question what the owner asked about it, for an area check.
    tiles is how many full-resolution tiles of the frame are stored beside the photo, for a thorough check.
    trend says what changed since the recent checks, trends how each area changed, and trend_days how many days the
    recent checks went back, today included; 0 when there were none. statuses is how each area looks.
    """

    id: str
    time: datetime
    reason: CheckReason
    content_type: str | None
    asked: bool
    summary: str | None = None
    issue: bool = False
    suggestion: str | None = None
    seen: dict[str, str] = field(default_factory=dict)
    note: str | None = None
    state: IssueState | None = None
    proposal_ids: tuple[str, ...] = ()
    area: Area | None = None
    question: str | None = None
    tiles: int = 0
    trend: str | None = None
    trends: dict[str, Trend] = field(default_factory=dict)
    trend_days: int = 0
    statuses: dict[str, Status] = field(default_factory=dict)

    def to_json(self) -> Record:
        """Serialise for storage and tools."""
        return {
            "id": self.id,
            "time": self.time.isoformat(),
            "reason": self.reason.value,
            "content_type": self.content_type,
            "asked": self.asked,
            "summary": self.summary,
            "issue": self.issue,
            "suggestion": self.suggestion,
            "seen": dict(self.seen),
            "note": self.note,
            "state": None if self.state is None else self.state.value,
            "proposal_ids": list(self.proposal_ids),
            "area": None if self.area is None else self.area.to_json(),
            "question": self.question,
            "tiles": self.tiles,
            "trend": self.trend,
            "trends": {area: trend.value for area, trend in self.trends.items()},
            "trend_days": self.trend_days,
            "statuses": {area: status.value for area, status in self.statuses.items()},
        }

    @classmethod
    def from_json(cls, data: Record) -> PhotoCheck:
        """Read from storage."""
        seen = data.get("seen")
        state = data.get("state")
        proposal_ids = data.get("proposal_ids")
        tiles = data.get("tiles")
        trends = data.get("trends")
        trend_days = data.get("trend_days")
        statuses = data.get("statuses")
        return cls(
            id=str(data["id"]),
            time=datetime.fromisoformat(str(data["time"])),
            reason=CheckReason(str(data["reason"])),
            content_type=_optional_str(data.get("content_type")),
            asked=data.get("asked") is True,
            summary=_optional_str(data.get("summary")),
            issue=data.get("issue") is True,
            suggestion=_optional_str(data.get("suggestion")),
            seen={str(key): str(value) for key, value in seen.items()} if isinstance(seen, dict) else {},
            note=_optional_str(data.get("note")),
            state=None if not isinstance(state, str) else IssueState(state),
            proposal_ids=tuple(str(item) for item in proposal_ids) if isinstance(proposal_ids, list) else (),
            area=Area.from_json(data.get("area")),
            question=_optional_str(data.get("question")),
            tiles=_count(tiles),
            trend=_optional_str(data.get("trend")),
            trends={str(area): Trend(trend) for area, trend in trends.items() if trend in TRENDS}
            if isinstance(trends, dict)
            else {},
            trend_days=_count(trend_days),
            statuses={str(area): Status(status) for area, status in statuses.items() if status in STATUSES}
            if isinstance(statuses, dict)
            else {},
        )


def is_photo_id(value: str) -> bool:
    """Whether the value has the shape of a photo id, a ULID."""
    return _PHOTO_ID.fullmatch(value) is not None


def photo_file(directory: Path, check: PhotoCheck) -> Path | None:
    """Where the check's photo is stored, or None when it has none. The name comes from the id and type only."""
    if check.content_type is None or not is_photo_id(check.id):
        return None
    extension = IMAGE_TYPES.get(check.content_type)
    return None if extension is None else directory / f"{check.id}{extension}"


def tile_files(directory: Path, check: PhotoCheck) -> list[Path]:
    """Where the check's tiles are stored, first to last, or none when its photo is not kept."""
    if photo_file(directory, check) is None:
        return []
    return [directory / f"{check.id}-{number}.jpg" for number in range(1, check.tiles + 1)]


def asked_on(checks: Iterable[PhotoCheck], day: date, tz: tzinfo) -> int:
    """How many times Claude was asked to look at a photo on the local day."""
    return sum(1 for check in checks if check.asked and check.time.astimezone(tz).date() == day)


def kept_checks(checks: Sequence[PhotoCheck], day: date, tz: tzinfo) -> list[PhotoCheck]:
    """The latest checks, every check from the local day, open issues and the latest issues dismissed."""
    oldest_kept = len(checks) - MAX_CHECKS
    dismissed = [check.id for check in checks if check.state is IssueState.DISMISSED][-MAX_DISMISSED:]
    return [
        check
        for index, check in enumerate(checks)
        if index >= oldest_kept
        or check.time.astimezone(tz).date() == day
        or check.state is IssueState.OPEN
        or check.id in dismissed
    ]


def without_old_photos(checks: Iterable[PhotoCheck], now: datetime, keep_days: int) -> list[PhotoCheck]:
    """The checks, with the photos older than keep_days let go."""
    oldest = now - timedelta(days=keep_days)
    return [check if check.time >= oldest else replace(check, content_type=None) for check in checks]


def recent_checks(checks: Iterable[PhotoCheck], check: PhotoCheck, tz: tzinfo) -> list[PhotoCheck]:
    """The latest full-frame check Claude saw on each of the last TREND_DAYS days before the check, oldest first."""
    day = check.time.astimezone(tz).date()
    oldest = day - timedelta(days=TREND_DAYS - 1)
    latest: dict[date, PhotoCheck] = {}
    for earlier in checks:
        earlier_day = earlier.time.astimezone(tz).date()
        if (
            earlier.id != check.id
            and earlier.time < check.time
            and earlier_day >= oldest
            and earlier.area is None
            and earlier.summary is not None
            and (earlier_day not in latest or latest[earlier_day].time < earlier.time)
        ):
            latest[earlier_day] = earlier
    return [latest[earlier_day] for earlier_day in sorted(latest)]


def dismissed_findings(checks: Iterable[PhotoCheck]) -> list[str]:
    """What the owner said is not a problem, oldest first."""
    return [check.summary for check in checks if check.state is IssueState.DISMISSED and check.summary is not None]


def cut_photo(data: bytes, area: Area, long_edge: int) -> bytes:
    """The area cut from the photo as a JPEG, scaled down to long_edge when bigger. Runs in the executor.

    Raises OSError when the photo can't be read.
    """
    with Image.open(io.BytesIO(data)) as image:
        cut = image.convert("RGB").crop(area.box(image.width, image.height))
    cut.thumbnail((long_edge, long_edge))
    out = io.BytesIO()
    cut.save(out, "JPEG", quality=90)
    return out.getvalue()


def tile_boxes(width: int, height: int) -> list[tuple[int, int, int, int]]:
    """Boxes of at most TILE pixels each way that cover the frame and overlap, left to right, then top to bottom."""
    columns = _starts(width)
    return [
        (left, top, min(width, left + TILE), min(height, top + TILE)) for top in _starts(height) for left in columns
    ]


def cut_tiles(data: bytes) -> list[bytes]:
    """The frame cut into overlapping tiles as JPEGs, at full resolution up to MAX_FRAME. Runs in the executor.

    Raises OSError when the photo can't be read.
    """
    with Image.open(io.BytesIO(data)) as image:
        frame = image.convert("RGB")
    frame.thumbnail((MAX_FRAME, MAX_FRAME))
    tiles = []
    for box in tile_boxes(frame.width, frame.height):
        out = io.BytesIO()
        frame.crop(box).save(out, "JPEG", quality=90)
        tiles.append(out.getvalue())
    return tiles


def write_photo(path: Path, data: bytes) -> None:
    """Store a photo, making its folder when needed. Runs in the executor."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def remove_unused(directory: Path, used: set[str]) -> None:
    """Delete every file in the folder whose name is not used. Runs in the executor."""
    if not directory.is_dir():
        return
    for path in directory.iterdir():
        if path.name not in used and path.is_file():
            path.unlink()


def _starts(length: int) -> list[int]:
    """Where the tiles start along one edge, spread evenly so each overlaps the next by at least TILE_OVERLAP."""
    if length <= TILE:
        return [0]
    count = math.ceil((length - TILE_OVERLAP) / (TILE - TILE_OVERLAP))
    return [round(index * (length - TILE) / (count - 1)) for index in range(count)]


def _optional_str(value: JsonValue) -> str | None:
    return value if isinstance(value, str) else None


def _count(value: JsonValue) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0
