"""Away periods: the days, the stored changes, the water change prep and the evening message lines."""

from datetime import UTC, date, datetime, timedelta

import pytest

from custom_components.tankkeeper.away import (
    MAX_AWAY_DAYS,
    Away,
    TaskChange,
    away_message,
    is_conditioner,
    light_line,
    water_change_prep,
)
from custom_components.tankkeeper.domain import InvalidInputError, Record

TRIP = Away(id="a", start=date(2026, 12, 14), end=date(2026, 12, 18))


def _at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 15, hour, minute, tzinfo=UTC)


def test_a_period_ends_on_or_after_it_starts() -> None:
    with pytest.raises(InvalidInputError, match="ends on or after"):
        Away(id="a", start=date(2026, 12, 14), end=date(2026, 12, 13))


def test_a_period_has_a_longest_length() -> None:
    longest = Away(id="a", start=TRIP.start, end=TRIP.start + timedelta(days=MAX_AWAY_DAYS - 1))

    assert longest.days == MAX_AWAY_DAYS
    with pytest.raises(InvalidInputError, match="at most"):
        Away(id="a", start=TRIP.start, end=TRIP.start + timedelta(days=MAX_AWAY_DAYS))


def test_a_task_change_must_be_an_object() -> None:
    with pytest.raises(ValueError, match="object"):
        TaskChange.from_json("t1")


def test_a_period_round_trips_with_its_changes() -> None:
    period = Away(
        id="a",
        start=TRIP.start,
        end=TRIP.end,
        note="Nobody visiting",
        changes=(TaskChange(task_id="t1", origin=TRIP.start, before=None, after={"text": "Full test"}),),
    )

    assert Away.from_record("a", period.to_record()) == period


@pytest.mark.parametrize(
    ("text", "volume", "expected"),
    [
        ("Rinse sponge", 54, None),
        ("Water change", 54, "Water change tomorrow: prepare the water"),
        ("Water change 25%", None, "Water change tomorrow: prepare the water"),
        ("Water change 25%", 54, "Water change tomorrow: prepare 13.5 L"),
    ],
)
def test_the_water_change_prep_says_what_it_can(text: str, volume: float | None, expected: str | None) -> None:
    assert water_change_prep(text, volume, None) == expected


def test_the_water_change_prep_adds_the_conditioner_dose_from_its_label() -> None:
    conditioner: Record = {"name": "Prime", "label_dose": {"amount_ml": 5, "per_litres": 200}}

    assert water_change_prep("Water change 50%", 80, conditioner) == (
        "Water change tomorrow: prepare 40 L, conditioner 1 ml"
    )


def test_a_conditioner_is_found_by_its_name_or_purpose() -> None:
    assert is_conditioner({"name": "Seachem Prime", "purpose": "Water conditioner"})
    assert is_conditioner({"name": "Dechlorinator"})
    assert not is_conditioner({"name": "Bio-CO2", "purpose": "Carbon"})


def test_the_light_line_says_when_the_light_came_on_and_went_off() -> None:
    assert light_line("Lamp", [], _at(20, 5)) == "Lamp did not come on today."
    assert light_line("Lamp", [(_at(10), _at(13)), (_at(15), _at(19))], _at(20, 5)) == (
        "Lamp came on at 10:00 and went off at 19:00."
    )
    assert light_line("Lamp", [(_at(10), _at(20, 5))], _at(20, 5)) == "Lamp came on at 10:00 and is still on."


def test_the_evening_message_counts_the_days() -> None:
    assert away_message(TRIP, date(2026, 12, 18), ["Lamp did not come on today."], "Watch") == (
        "Away day 5 of 5, back Sat 19 Dec.\nLamp did not come on today.\nStatus: Watch."
    )
