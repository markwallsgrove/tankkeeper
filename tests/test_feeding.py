"""Feeding: meal times from the light, the stored settings, notification actions and the signs of too much food."""

from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import hegel
from hegel import generators as gs
import pytest

from custom_components.tankkeeper.domain import InvalidInputError
from custom_components.tankkeeper.feeding import (
    FEED_LESS_ACTION,
    Anchor,
    DueMeal,
    Feed,
    Feeding,
    Meal,
    Outcome,
    feed_action,
    feed_entry,
    feed_summary,
    meals_on,
    nitrate_rise,
    overfeeding,
    parse_feed,
    parse_feed_action,
)
from custom_components.tankkeeper.plan import Weekday
from custom_components.tankkeeper.rules import Facts, Level, Reading, Rule, RuleSettings, Stage, evaluate

LONDON = ZoneInfo("Europe/London")
THURSDAY = date(2026, 12, 3)
SUNDAY = date(2026, 12, 6)
LIGHT = (time(12), time(20))
ON = Feeding(enabled=True)
NOW = datetime(2026, 12, 3, 8, tzinfo=UTC)


def test_meals_are_half_an_hour_inside_the_light() -> None:
    assert [due.at for due in meals_on(ON, THURSDAY, LIGHT)] == [time(12, 30), time(19, 30)]


@pytest.mark.parametrize(
    ("feeding", "day", "light"),
    [(Feeding(), THURSDAY, LIGHT), (ON, SUNDAY, LIGHT), (ON, THURSDAY, None)],
    ids=["off", "fast day", "no light"],
)
def test_no_meals_are_due(feeding: Feeding, day: date, light: tuple[time, time] | None) -> None:
    assert meals_on(feeding, day, light) == []


def test_meal_times_stay_within_the_day() -> None:
    early = Meal(anchor=Anchor.LIGHT_ON, offset_minutes=-240, food="Flakes")
    late = Meal(anchor=Anchor.LIGHT_OFF, offset_minutes=240, food="Pellets")

    assert early.at(time(1), time(23)) == time(0)
    assert late.at(time(1), time(23)) == time(23, 59)


@hegel.composite
def meals(tc: hegel.TestCase) -> Meal:
    """A meal anywhere the settings allow."""
    return Meal(
        anchor=tc.draw(gs.sampled_from(list(Anchor))),
        offset_minutes=tc.draw(gs.integers(min_value=-240, max_value=240)),
        food=tc.draw(gs.sampled_from(["Flakes", "Pellets", "Bloodworm"])),
        amount=tc.draw(gs.sampled_from(["", "A pinch"])),
    )


@hegel.composite
def feedings(tc: hegel.TestCase) -> Feeding:
    """Feeding settings the checks accept."""
    meal_list = tc.draw(gs.lists(meals(), min_size=1, max_size=6))
    fast_days = tc.draw(gs.lists(gs.sampled_from(list(Weekday)), max_size=6, unique=True))
    return Feeding(
        enabled=tc.draw(gs.booleans()),
        meals=tuple(meal_list),
        fast_days=frozenset(fast_days),
        rise_watch=tc.draw(gs.sampled_from([0.5, 2.0, 3.5])),
        food_left_watch=tc.draw(gs.integers(min_value=1, max_value=42)),
    )


@hegel.test
def test_settings_survive_storage(tc: hegel.TestCase) -> None:
    feeding = tc.draw(feedings())
    feeding.check()
    assert Feeding.from_json(feeding.to_json()) == feeding


@hegel.test
def test_meals_are_in_time_order_and_each_comes_once(tc: hegel.TestCase) -> None:
    feeding = replace(tc.draw(feedings()), enabled=True, fast_days=frozenset())
    due = meals_on(feeding, THURSDAY, LIGHT)
    assert [item.at for item in due] == sorted(item.at for item in due)
    assert sorted(item.index for item in due) == list(range(len(feeding.meals)))


@hegel.test
def test_feed_actions_parse_back(tc: hegel.TestCase) -> None:
    outcome = tc.draw(gs.sampled_from(list(Outcome)))
    day = THURSDAY + timedelta(days=tc.draw(gs.integers(min_value=-400, max_value=400)))
    meal = tc.draw(gs.integers(min_value=0, max_value=5))
    assert parse_feed_action(feed_action(outcome, day, meal)) == (outcome, day, meal)


@pytest.mark.parametrize(
    "action",
    ["TANKKEEPER_COMPLETE|abc", "TANKKEEPER_FEED_EATEN|2026-12-03|", "TANKKEEPER_FEED_EATEN|not-a-day|0", ""],
)
def test_other_actions_are_not_feeding(action: str) -> None:
    assert parse_feed_action(action) is None


def test_defaults_are_off_with_two_meals_and_a_fast_day() -> None:
    feeding = Feeding.from_json(None)

    assert feeding == Feeding()
    assert not feeding.enabled
    assert len(feeding.meals) == 2
    assert feeding.fast_days == {Weekday.SUN}


def test_missing_and_wrong_values_take_the_defaults() -> None:
    assert Feeding.from_json({"enabled": "yes", "rise_watch": True, "food_left_watch": 1.5}) == Feeding()


def test_a_meal_needs_a_whole_offset() -> None:
    with pytest.raises(InvalidInputError, match="offset_minutes"):
        Meal.from_json({"anchor": "light_on", "offset_minutes": 1.5, "food": "Flakes"})


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"meals": ()}, "at least one meal"),
        ({"meals": (Meal(anchor=Anchor.LIGHT_ON, offset_minutes=0, food="Flakes"),) * 7}, "at most 6"),
        ({"meals": (Meal(anchor=Anchor.LIGHT_ON, offset_minutes=0, food=""),)}, "a food"),
        ({"meals": (Meal(anchor=Anchor.LIGHT_ON, offset_minutes=241, food="Flakes"),)}, "within 240"),
        ({"fast_days": frozenset(Weekday)}, "one day to feed"),
        ({"rise_watch": 0.0}, "rise_watch"),
        ({"food_left_watch": 0}, "food_left_watch"),
    ],
)
def test_check_refuses_settings_that_cannot_run(change: dict[str, object], message: str) -> None:
    with pytest.raises(InvalidInputError, match=message):
        replace(ON, **change).check()  # type: ignore[arg-type]


def _due() -> DueMeal:
    return meals_on(ON, THURSDAY, LIGHT)[0]


@pytest.mark.parametrize(
    ("outcome", "summary"),
    [
        (Outcome.EATEN, "Fed Flakes"),
        (Outcome.FOOD_LEFT, "Fed Flakes, food left"),
        (Outcome.SKIPPED, "Feeding skipped: Flakes"),
    ],
)
def test_a_feed_is_logged_and_read_back(outcome: Outcome, summary: str) -> None:
    entry = feed_entry(_due(), outcome, NOW, None)

    assert feed_summary(_due(), outcome) == summary
    assert parse_feed(entry, NOW) == Feed(time=NOW, day=THURSDAY, meal=0, outcome=outcome)


@pytest.mark.parametrize(
    "entry",
    [
        {"kind": "dose"},
        {"kind": "feed", "meal": True, "outcome": "eaten", "day": "2026-12-03"},
        {"kind": "feed", "meal": 0, "outcome": "gobbled", "day": "2026-12-03"},
        {"kind": "feed", "meal": 0, "outcome": "eaten", "day": "soon"},
    ],
)
def test_other_log_entries_are_not_feeds(entry: dict[str, object]) -> None:
    assert parse_feed(entry, NOW) is None  # type: ignore[arg-type]


def _days(*values: tuple[int, float]) -> list[tuple[date, float]]:
    return [(THURSDAY - timedelta(days=ago), value) for ago, value in values]


def test_the_rise_counts_from_the_last_water_change() -> None:
    rise = nitrate_rise(_days((10, 30), (8, 60), (6, 40), (2, 52)), THURSDAY)

    assert rise is not None
    assert (rise.first, rise.last, rise.per_day) == (40, 52, 3)


@pytest.mark.parametrize(
    "readings",
    [_days(), _days((1, 40), (0, 45)), _days((20, 40), (16, 80))],
    ids=["no tests", "too close", "stale"],
)
def test_no_rise_without_enough_tests(readings: list[tuple[date, float]]) -> None:
    assert nitrate_rise(readings, THURSDAY) is None


@hegel.test
def test_a_drop_always_starts_a_new_rise(tc: hegel.TestCase) -> None:
    values = tc.draw(gs.lists(gs.sampled_from([0.0, 5.0, 10.0, 20.0, 40.0, 80.0]), min_size=1, max_size=8))
    readings = [(THURSDAY - timedelta(days=2 * (len(values) - index)), value) for index, value in enumerate(values)]
    rise = nitrate_rise(readings, THURSDAY)
    if rise is not None:
        assert rise.per_day >= 0
        assert all(value >= rise.first for day, value in readings if day >= rise.since)


def _feeds(*outcomes: tuple[int, Outcome]) -> list[Feed]:
    return [Feed(time=NOW, day=THURSDAY - timedelta(days=ago), meal=0, outcome=outcome) for ago, outcome in outcomes]


def test_a_fast_rise_and_food_left_both_say_feed_less() -> None:
    signs = overfeeding(
        ON,
        _days((6, 40), (2, 52)),
        _feeds((1, Outcome.FOOD_LEFT), (3, Outcome.FOOD_LEFT), (9, Outcome.FOOD_LEFT), (0, Outcome.EATEN)),
        THURSDAY,
    )

    assert signs.too_much
    assert signs.food_left == 2
    assert signs.reasons == (
        "Nitrate rose 3 ppm a day from 40 to 52 since 27 Nov, above 2.",
        "Food was left at 2 meals in 7 days.",
    )


def test_a_slow_rise_is_fine() -> None:
    signs = overfeeding(ON, _days((6, 40), (3, 45)), _feeds((1, Outcome.FOOD_LEFT)), THURSDAY)

    assert not signs.too_much
    assert signs.reasons == ()


def _facts(feeding: Feeding | None, nitrate: list[tuple[int, float]]) -> Facts:
    return Facts(
        now=NOW,
        tz=LONDON,
        stage=Stage.CYCLED,
        readings=tuple(
            Reading(time=NOW - timedelta(days=ago), source="tank", values={"nitrate": value}) for ago, value in nitrate
        ),
        tasks=(),
        lights=(),
        feeding=feeding,
    )


def _feeding_results(facts: Facts) -> list[tuple[Level, str | None]]:
    return [
        (result.level, result.action)
        for result in evaluate(facts, RuleSettings()).results
        if result.rule is Rule.FEEDING
    ]


def test_the_feeding_rule_runs_only_while_feeding_is_on() -> None:
    nitrate = [(6, 40.0), (2, 60.0)]

    assert _feeding_results(_facts(None, nitrate)) == []
    assert _feeding_results(_facts(Feeding(), nitrate)) == []
    assert _feeding_results(_facts(ON, [(6, 40.0), (2, 42.0)])) == [(Level.ON_COURSE, None)]
    assert _feeding_results(_facts(ON, nitrate)) == [(Level.WATCH, FEED_LESS_ACTION)]
