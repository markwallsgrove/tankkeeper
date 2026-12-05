"""Feeding: the meals, when each is due from the light, what was fed, and signs of too much food.

No Home Assistant imports.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from enum import StrEnum

from .domain import InvalidInputError, JsonValue, Record
from .plan import Weekday

FEEDING_ID = "feeding"
FEED_KIND = "feed"
FEED_ACTION_PREFIX = "TANKKEEPER_FEED_"
FOOD_LEFT_DAYS = 7
RISE_MIN_DAYS = 2
RISE_STALE_DAYS = 14
MAX_OFFSET_MINUTES = 240
MAX_MEALS = 6
MINUTES_PER_DAY = 24 * 60
DEFAULT_AMOUNT = "What they eat in 2 minutes"
FEED_LESS_ACTION = (
    "Feed less: cut each meal by about a quarter, take out food left after 2 minutes, and test nitrate again in a week."
)


class Anchor(StrEnum):
    """What a meal's time counts from."""

    LIGHT_ON = "light_on"
    LIGHT_OFF = "light_off"


class Outcome(StrEnum):
    """What happened at a meal."""

    EATEN = "eaten"
    FOOD_LEFT = "food_left"
    SKIPPED = "skipped"


OUTCOME_TITLES = {Outcome.EATEN: "Fed", Outcome.FOOD_LEFT: "Food left", Outcome.SKIPPED: "Skip"}


@dataclass(frozen=True, slots=True, kw_only=True)
class Meal:
    """One meal a day, a number of minutes after (or, when negative, before) the light turns on or off."""

    anchor: Anchor
    offset_minutes: int
    food: str
    amount: str = DEFAULT_AMOUNT

    def at(self, light_on: time, light_off: time) -> time:
        """The time of the meal on a day with these light times, kept within the day."""
        anchor = light_on if self.anchor is Anchor.LIGHT_ON else light_off
        minutes = anchor.hour * 60 + anchor.minute + self.offset_minutes
        minutes = min(max(minutes, 0), MINUTES_PER_DAY - 1)
        return time(minutes // 60, minutes % 60)

    def text(self) -> str:
        """The food and amount, as a reminder says it."""
        return f"{self.food}, {self.amount}" if self.amount else self.food

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {
            "anchor": self.anchor.value,
            "offset_minutes": self.offset_minutes,
            "food": self.food,
            "amount": self.amount,
        }

    @classmethod
    def from_json(cls, data: Mapping[str, JsonValue]) -> Meal:
        """Read from storage or tool input."""
        offset = data.get("offset_minutes")
        if not isinstance(offset, int) or isinstance(offset, bool):
            raise InvalidInputError("A meal needs offset_minutes as a whole number")
        return cls(
            anchor=Anchor(str(data.get("anchor"))),
            offset_minutes=offset,
            food=str(data.get("food") or "").strip(),
            amount=str(data.get("amount") or "").strip(),
        )


DEFAULT_MEALS = (
    Meal(anchor=Anchor.LIGHT_ON, offset_minutes=30, food="Flakes"),
    Meal(anchor=Anchor.LIGHT_OFF, offset_minutes=-30, food="Flakes"),
)


@dataclass(frozen=True, slots=True, kw_only=True)
class Feeding:
    """The feeding settings. Off until the tank has fish; the meals are kept while it is off."""

    enabled: bool = False
    meals: tuple[Meal, ...] = DEFAULT_MEALS
    fast_days: frozenset[Weekday] = frozenset({Weekday.SUN})
    rise_watch: float = 2.0
    food_left_watch: int = 2

    def check(self) -> None:
        """Raise InvalidInputError for settings the reminders cannot run."""
        problems = [
            message
            for broken, message in (
                (not self.meals, "Give at least one meal"),
                (len(self.meals) > MAX_MEALS, f"Give at most {MAX_MEALS} meals"),
                (any(not meal.food for meal in self.meals), "Give each meal a food"),
                (
                    any(abs(meal.offset_minutes) > MAX_OFFSET_MINUTES for meal in self.meals),
                    f"Keep each meal within {MAX_OFFSET_MINUTES} minutes of the light turning on or off",
                ),
                (len(self.fast_days) == len(Weekday), "Leave at least one day to feed"),
                (self.rise_watch <= 0, "rise_watch must be above 0"),
                (self.food_left_watch < 1, "food_left_watch must be at least 1"),
            )
            if broken
        ]
        if problems:
            raise InvalidInputError(". ".join(problems))

    def to_json(self) -> Record:
        """Serialise for storage."""
        return {
            "enabled": self.enabled,
            "meals": [meal.to_json() for meal in self.meals],
            "fast_days": [day.value for day in Weekday if day in self.fast_days],
            "rise_watch": self.rise_watch,
            "food_left_watch": self.food_left_watch,
        }

    @classmethod
    def from_json(cls, data: Record | None) -> Feeding:
        """Read from storage. Missing settings take their defaults."""
        stored = data or {}
        default = cls()
        meals = stored.get("meals")
        fast_days = stored.get("fast_days")
        rise_watch = stored.get("rise_watch")
        food_left_watch = stored.get("food_left_watch")
        return cls(
            enabled=stored.get("enabled") is True,
            meals=(
                tuple(Meal.from_json(meal) for meal in meals if isinstance(meal, dict))
                if isinstance(meals, list)
                else default.meals
            ),
            fast_days=(
                frozenset(Weekday(str(day)) for day in fast_days) if isinstance(fast_days, list) else default.fast_days
            ),
            rise_watch=float(rise_watch)
            if isinstance(rise_watch, int | float) and not isinstance(rise_watch, bool)
            else default.rise_watch,
            food_left_watch=food_left_watch
            if isinstance(food_left_watch, int) and not isinstance(food_left_watch, bool)
            else default.food_left_watch,
        )


@dataclass(frozen=True, slots=True, kw_only=True)
class DueMeal:
    """A meal on a day, at its time."""

    index: int
    day: date
    at: time
    meal: Meal


def meals_on(feeding: Feeding, day: date, light: tuple[time, time] | None) -> list[DueMeal]:
    """The meals due on a day, earliest first. None on a fast day, while feeding is off, or without a light."""
    if not feeding.enabled or light is None or list(Weekday)[day.weekday()] in feeding.fast_days:
        return []
    light_on, light_off = light
    due = [
        DueMeal(index=index, day=day, at=meal.at(light_on, light_off), meal=meal)
        for index, meal in enumerate(feeding.meals)
    ]
    return sorted(due, key=lambda item: (item.at, item.index))


@dataclass(frozen=True, slots=True, kw_only=True)
class Feed:
    """A meal recorded in the log."""

    time: datetime
    day: date
    meal: int
    outcome: Outcome


def feed_entry(due: DueMeal, outcome: Outcome, moment: datetime, note: str | None) -> Record:
    """The log entry for a meal."""
    return {
        "kind": FEED_KIND,
        "time": moment.isoformat(),
        "day": due.day.isoformat(),
        "meal": due.index,
        "food": due.meal.food,
        "amount": due.meal.amount,
        "outcome": outcome.value,
        "notes": note,
    }


def feed_id(day: date, meal: int) -> str:
    """The log id of a meal, the same each time it is recorded."""
    return f"feed-{day.isoformat()}-{meal}"


def feed_summary(due: DueMeal, outcome: Outcome) -> str:
    """The history summary for a recorded meal."""
    if outcome is Outcome.SKIPPED:
        return f"Feeding skipped: {due.meal.food}"
    if outcome is Outcome.FOOD_LEFT:
        return f"Fed {due.meal.food}, food left"
    return f"Fed {due.meal.food}"


def parse_feed(record: Mapping[str, JsonValue], moment: datetime) -> Feed | None:
    """A meal from a log entry, or None when the entry is not one."""
    if record.get("kind") != FEED_KIND:
        return None
    meal = record.get("meal")
    if not isinstance(meal, int) or isinstance(meal, bool) or record.get("outcome") not in list(Outcome):
        return None
    try:
        day = date.fromisoformat(str(record.get("day")))
    except ValueError:
        return None
    return Feed(time=moment, day=day, meal=meal, outcome=Outcome(str(record["outcome"])))


def feed_action(outcome: Outcome, day: date, meal: int) -> str:
    """The notification action that records a meal."""
    return f"{FEED_ACTION_PREFIX}{outcome.value.upper()}|{day.isoformat()}|{meal}"


def parse_feed_action(action: str) -> tuple[Outcome, date, int] | None:
    """The outcome, day and meal from a notification action, or None when it is not a feeding action."""
    name, _, rest = action.partition("|")
    day_text, _, meal_text = rest.partition("|")
    outcome = next((item for item in Outcome if name == f"{FEED_ACTION_PREFIX}{item.value.upper()}"), None)
    if outcome is None or not meal_text.isdigit():
        return None
    try:
        return outcome, date.fromisoformat(day_text), int(meal_text)
    except ValueError:
        return None


@dataclass(frozen=True, slots=True, kw_only=True)
class Rise:
    """How fast nitrate rose between two tests with no water change between them."""

    since: date
    until: date
    first: float
    last: float

    @property
    def per_day(self) -> float:
        """The rise in ppm a day."""
        return (self.last - self.first) / (self.until - self.since).days


def nitrate_rise(readings: Iterable[tuple[date, float]], today: date) -> Rise | None:
    """The rise since the last drop in nitrate, which a water change makes.

    Tap water sets where nitrate starts after a change, not how fast it climbs, so the slope measures the food.
    None without two tests at least RISE_MIN_DAYS apart since the last drop, or when the newest is stale.
    """
    ordered = sorted(readings, key=lambda item: item[0])
    if not ordered or (today - ordered[-1][0]).days > RISE_STALE_DAYS:
        return None
    start = 0
    for index in range(1, len(ordered)):
        if ordered[index][1] < ordered[index - 1][1]:
            start = index
    since, first = ordered[start]
    until, last = ordered[-1]
    if (until - since).days < RISE_MIN_DAYS:
        return None
    return Rise(since=since, until=until, first=first, last=last)


def food_left(feeds: Iterable[Feed], today: date) -> int:
    """How many meals had food left in the last FOOD_LEFT_DAYS days."""
    first = today - timedelta(days=FOOD_LEFT_DAYS - 1)
    return sum(1 for feed in feeds if feed.outcome is Outcome.FOOD_LEFT and first <= feed.day <= today)


@dataclass(frozen=True, slots=True, kw_only=True)
class Signs:
    """The signs of too much food, and the reasons each one gives."""

    rise: Rise | None
    food_left: int
    reasons: tuple[str, ...]

    @property
    def too_much(self) -> bool:
        """Whether any sign says to feed less."""
        return bool(self.reasons)


def overfeeding(feeding: Feeding, nitrate: Iterable[tuple[date, float]], feeds: Iterable[Feed], today: date) -> Signs:
    """The signs of too much food from the nitrate tests and the meals with food left."""
    rise = nitrate_rise(nitrate, today)
    left = food_left(feeds, today)
    reasons: list[str] = []
    if rise is not None and rise.per_day > feeding.rise_watch:
        reasons.append(
            f"Nitrate rose {_number(rise.per_day)} ppm a day from {_number(rise.first)} to {_number(rise.last)} "
            f"since {_day(rise.since)}, above {_number(feeding.rise_watch)}."
        )
    if left >= feeding.food_left_watch:
        reasons.append(f"Food was left at {left} meals in {FOOD_LEFT_DAYS} days.")
    return Signs(rise=rise, food_left=left, reasons=tuple(reasons))


def _number(value: float) -> str:
    return f"{value:g}" if value == round(value, 1) else f"{value:.1f}"


def _day(day: date) -> str:
    return f"{day.day} {day.strftime('%b')}"
