"""Filters: when each care item is due, what a check changes, and the filter rule."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import hegel
from hegel import generators as gs
import pytest

from custom_components.tankkeeper.domain import InvalidInputError, JsonValue
from custom_components.tankkeeper.filters import (
    Care,
    Done,
    Due,
    Filter,
    FilterType,
    Fitting,
    Flow,
    Interval,
    Media,
    MediaKind,
    care_due_on,
    care_items,
    care_task_id,
    care_task_text,
    care_tasks,
    check_summary,
    disturbed,
    media_id_for,
    parse_care_task_id,
    record_check,
)
from custom_components.tankkeeper.rules import Facts, Level, Reading, Rule, RuleSettings, Stage, evaluate

LONDON = ZoneInfo("Europe/London")
SET_UP = date(2026, 11, 21)
NOW = datetime(2026, 12, 19, 8, tzinfo=UTC)
TODAY = date(2026, 12, 19)

CARBON = Media(id="carbon", name="Carbon bag", kind=MediaKind.CHEMICAL, replace=Interval(watch_days=28, act_days=42))
SPONGE = Media(id="sponge", name="Sponge", kind=MediaKind.MECHANICAL, clean=Interval(watch_days=14, act_days=28))
CERAMIC = Media(id="ceramic", name="Ceramic", kind=MediaKind.BIOLOGICAL, clean=Interval(watch_days=14, act_days=28))
EFX = Filter(
    id="efx",
    name="EFX 400",
    type=FilterType.CANISTER,
    set_up=SET_UP,
    flow_lph=1400,
    service=Interval(watch_days=28, act_days=42, note="Clean the impeller at every service"),
    media=(SPONGE, CARBON, CERAMIC),
)
SPRAY_BAR = Fitting(id="spray_bar", name="Spray bar", clean=Interval(watch_days=28, act_days=42))


def _items(filter_: Filter, today: date = TODAY, *, cycling: bool = False) -> dict[tuple[str | None, Care], Due]:
    return {(item.media_id, item.care): item.due for item in care_items(filter_, today, cycling=cycling)}


def _facts(*filters: Filter, stage: Stage | None = Stage.CYCLED, readings: tuple[Reading, ...] = ()) -> Facts:
    return Facts(now=NOW, tz=LONDON, stage=stage, readings=readings, tasks=(), lights=(), filters=filters)


def test_care_is_due_from_the_set_up_date_until_done() -> None:
    assert _items(EFX, SET_UP + timedelta(days=13)) == {
        (None, Care.SERVICE): Due.OK,
        ("sponge", Care.CLEAN): Due.OK,
        ("carbon", Care.REPLACE): Due.OK,
        ("ceramic", Care.CLEAN): Due.OK,
    }
    assert _items(EFX, SET_UP + timedelta(days=14))[("sponge", Care.CLEAN)] is Due.DUE
    assert _items(EFX, SET_UP + timedelta(days=28))[("sponge", Care.CLEAN)] is Due.LATE
    assert _items(EFX, SET_UP + timedelta(days=28))[("carbon", Care.REPLACE)] is Due.DUE
    assert _items(EFX, SET_UP + timedelta(days=42))[("carbon", Care.REPLACE)] is Due.LATE


def test_items_come_soonest_due_first_with_dates() -> None:
    [first, *_] = care_items(EFX, TODAY, cycling=False)

    assert first.text == "Clean Sponge"
    assert first.to_json(TODAY) == {
        "filter_id": "efx",
        "media_id": "sponge",
        "fitting_id": None,
        "name": "Sponge",
        "care": "clean",
        "text": "Clean Sponge",
        "last": "2026-11-21",
        "due_on": "2026-12-05",
        "late_on": "2026-12-19",
        "days": 28,
        "watch_days": 14,
        "act_days": 28,
        "note": None,
        "due": "late",
    }


def test_biological_cleaning_is_held_while_cycling() -> None:
    assert _items(EFX, cycling=True)[("ceramic", Care.CLEAN)] is Due.HELD
    assert _items(EFX, cycling=True)[("sponge", Care.CLEAN)] is Due.LATE


def test_care_due_on_a_day_leaves_out_held_care() -> None:
    due = date(2026, 12, 5)

    assert [item.text for item in care_due_on(EFX, due, cycling=False)] == ["Clean Sponge", "Clean Ceramic"]
    assert [item.text for item in care_due_on(EFX, due, cycling=True)] == ["Clean Sponge"]
    assert care_due_on(EFX, date(2026, 12, 6), cycling=False) == []


def test_care_tasks_group_each_day_of_a_filter_up_to_the_last_day() -> None:
    tasks = care_tasks([EFX], date(2026, 12, 19), cycling=True)

    assert [(task.id, task.day, task.text) for task in tasks] == [
        ("care-efx-20261205", date(2026, 12, 5), "Filter: clean Sponge"),
        ("care-efx-20261219", date(2026, 12, 19), "Filter: service, replace Carbon bag"),
    ]
    assert care_tasks([EFX], date(2026, 12, 18), cycling=True)[1:] == []


def test_late_care_shows_on_today_and_keeps_its_due_day_and_id() -> None:
    tasks = care_tasks([EFX], date(2026, 12, 19), cycling=True, today=date(2026, 12, 10))

    assert [(task.id, task.day, task.due) for task in tasks] == [
        ("care-efx-20261205", date(2026, 12, 10), date(2026, 12, 5)),
        ("care-efx-20261219", date(2026, 12, 19), None),
    ]


def test_a_care_task_names_the_filter_only_when_there_are_several() -> None:
    bare = replace(EFX, media=())
    other = replace(bare, id="hob", name="HOB 200", service=None)

    [task] = care_tasks([bare], TODAY, cycling=False)
    [first, *_] = care_tasks([bare, other], TODAY, cycling=False)

    assert task.text == "Filter: service"
    assert first.text == "EFX 400: service"


def test_care_task_text_counts_two_or_more_media_of_a_verb() -> None:
    items = care_items(EFX, TODAY + timedelta(days=60), cycling=False)

    assert care_task_text(items) == "service, clean 2 media, replace Carbon bag"


def test_a_fitting_is_cleaned_on_its_own_schedule_and_never_held() -> None:
    filter_ = replace(EFX, media=(), service=None, fittings=(SPRAY_BAR,))

    [item] = care_items(filter_, SET_UP + timedelta(days=28), cycling=True)

    assert (item.fitting_id, item.media_id, item.care, item.due) == ("spray_bar", None, Care.CLEAN, Due.DUE)
    assert item.to_json(TODAY)["fitting_id"] == "spray_bar"
    assert care_items(replace(filter_, fittings=(replace(SPRAY_BAR, clean=None),)), TODAY, cycling=False) == []


def test_a_fitting_task_names_the_fitting() -> None:
    filter_ = replace(EFX, media=(), service=None, fittings=(SPRAY_BAR,))

    [task] = care_tasks([filter_], SET_UP + timedelta(days=28), cycling=False)

    assert task.text == "Filter: clean Spray bar"


@pytest.mark.parametrize(
    ("task_id", "parsed"),
    [
        (care_task_id("efx", TODAY), ("efx", TODAY)),
        ("01KTASK", None),
        ("care-efx-2026", None),
        ("care--20261219", None),
    ],
)
def test_care_task_ids_name_the_filter_and_day(task_id: str, parsed: tuple[str, date] | None) -> None:
    assert parse_care_task_id(task_id) == parsed


def test_a_check_moves_the_last_dates_and_keeps_the_flow() -> None:
    day = date(2026, 12, 18)

    checked = record_check(
        EFX, day, [Done(care=Care.CLEAN, media_id="sponge"), Done(care=Care.REPLACE, media_id="carbon")], Flow.WEAKER
    )

    assert checked.medium("sponge").cleaned == day
    assert checked.medium("carbon").replaced == day
    assert checked.flow is Flow.WEAKER
    assert checked.inspected == day
    assert _items(checked)[("sponge", Care.CLEAN)] is Due.OK
    assert _items(checked)[("carbon", Care.REPLACE)] is Due.OK


def test_replacing_a_medium_restarts_its_cleaning() -> None:
    checked = record_check(EFX, date(2026, 12, 18), [Done(care=Care.REPLACE, media_id="sponge")], None)

    assert _items(checked)[("sponge", Care.CLEAN)] is Due.OK


def test_a_service_counts_as_an_inspection() -> None:
    filter_ = Filter(
        id="f",
        name="F",
        type=FilterType.INTERNAL,
        set_up=SET_UP,
        inspect=Interval(watch_days=7, act_days=14),
    )

    checked = record_check(filter_, date(2026, 12, 18), [Done(care=Care.SERVICE)], None)

    assert checked.serviced == date(2026, 12, 18)
    assert _items(checked) == {(None, Care.INSPECT): Due.OK}


def test_a_check_cleans_a_fitting() -> None:
    day = date(2026, 12, 18)
    filter_ = replace(EFX, fittings=(SPRAY_BAR,))

    checked = record_check(filter_, day, [Done(care=Care.CLEAN, fitting_id="spray_bar")], Flow.NORMAL)

    assert checked.fitting("spray_bar").cleaned == day
    assert checked.medium("sponge").cleaned is None
    assert checked.inspected == day


@pytest.mark.parametrize(
    ("done", "message"),
    [
        (Done(care=Care.CLEAN), "clean needs a media_id"),
        (Done(care=Care.SERVICE, media_id="sponge"), "service is for the filter, not a medium"),
        (Done(care=Care.CLEAN, media_id="wool"), "EFX 400 has no medium wool"),
        (Done(care=Care.REPLACE, fitting_id="spray_bar"), "A fitting is cleaned, not given replace"),
        (Done(care=Care.CLEAN, media_id="sponge", fitting_id="spray_bar"), "not both"),
        (Done(care=Care.CLEAN, fitting_id="hose"), "EFX 400 has no fitting hose"),
    ],
)
def test_a_check_refuses_care_that_does_not_fit(done: Done, message: str) -> None:
    with pytest.raises(InvalidInputError, match=message):
        record_check(replace(EFX, fittings=(SPRAY_BAR,)), TODAY, [done], None)


@pytest.mark.parametrize(
    ("filter_", "message"),
    [
        (Filter(id="f", name=" ", type=FilterType.OTHER, set_up=SET_UP), "Give the filter a name"),
        (
            Filter(id="f", name="F", type=FilterType.OTHER, set_up=SET_UP, service=Interval(watch_days=9, act_days=8)),
            "act_days must not be under watch_days",
        ),
        (
            Filter(id="f", name="F", type=FilterType.OTHER, set_up=SET_UP, inspect=Interval(watch_days=0, act_days=8)),
            "days must be 1 to 730",
        ),
        (Filter(id="f", name="F", type=FilterType.OTHER, set_up=SET_UP, media=(SPONGE, SPONGE)), "its own id"),
        (Filter(id="f", name="F", type=FilterType.OTHER, set_up=SET_UP, flow_lph=0), "flow_lph must be above 0"),
        (
            Filter(id="f", name="F", type=FilterType.OTHER, set_up=SET_UP, media=(replace(SPONGE, name=" "),)),
            "Give each medium a name",
        ),
        (
            Filter(id="f", name="F", type=FilterType.OTHER, set_up=SET_UP, fittings=(SPRAY_BAR, SPRAY_BAR)),
            "Each fitting needs its own id",
        ),
        (
            Filter(id="f", name="F", type=FilterType.OTHER, set_up=SET_UP, fittings=(replace(SPRAY_BAR, name=" "),)),
            "Give each fitting a name",
        ),
        (
            Filter(
                id="f",
                name="F",
                type=FilterType.OTHER,
                set_up=SET_UP,
                fittings=(replace(SPRAY_BAR, clean=Interval(watch_days=9, act_days=8)),),
            ),
            "Spray bar clean",
        ),
    ],
)
def test_check_refuses_a_broken_filter(filter_: Filter, message: str) -> None:
    with pytest.raises(InvalidInputError, match=message):
        filter_.check()


def test_a_filter_round_trips_through_storage() -> None:
    checked = record_check(EFX, TODAY, [Done(care=Care.CLEAN, media_id="sponge")], Flow.NORMAL)

    assert Filter.from_record("efx", checked.to_record()) == checked


def test_a_filter_stored_before_fittings_has_none() -> None:
    record = EFX.to_record()
    del record["fittings"]

    assert Filter.from_record("efx", record).fittings == ()


@hegel.test
def test_a_fitting_round_trips_and_its_clean_moves_to_the_check_day(tc: hegel.TestCase) -> None:
    watch = tc.draw(gs.integers(min_value=1, max_value=730))
    act = tc.draw(gs.integers(min_value=watch, max_value=730))
    day = SET_UP + timedelta(days=tc.draw(gs.integers(min_value=0, max_value=800)))
    fitting = Fitting(id="spray_bar", name="Spray bar", clean=Interval(watch_days=watch, act_days=act))
    filter_ = replace(EFX, fittings=(fitting,))

    checked = record_check(filter_, day, [Done(care=Care.CLEAN, fitting_id="spray_bar")], None)
    [item] = [item for item in care_items(checked, day, cycling=True) if item.fitting_id == "spray_bar"]

    assert Filter.from_record("efx", checked.to_record()) == checked
    assert (item.due_on, item.late_on, item.due) == (day + timedelta(days=watch), day + timedelta(days=act), Due.OK)


def test_a_stored_filter_needs_its_set_up_date() -> None:
    with pytest.raises(InvalidInputError, match="set-up date"):
        Filter.from_record("efx", {**EFX.to_record(), "set_up": None})


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("name", 4, "Expected a string"),
        ("flow_lph", "fast", "Expected an integer"),
        ("media", {}, "Expected a list"),
        ("media", ["sponge"], "Expected an object"),
    ],
)
def test_a_broken_stored_filter_is_refused(field: str, value: JsonValue, message: str) -> None:
    with pytest.raises(TypeError, match=message):
        Filter.from_record("efx", {**EFX.to_record(), field: value})


def test_media_ids_come_from_names_and_stay_unique() -> None:
    assert media_id_for("Blue sponge (15 ppi)", []) == "blue_sponge_15_ppi"
    assert media_id_for("Sponge", ["sponge", "sponge_2"]) == "sponge_3"
    assert media_id_for("!!", []) == "media"


def test_check_summary_names_what_was_done() -> None:
    summary = check_summary(EFX, [Done(care=Care.SERVICE), Done(care=Care.CLEAN, media_id="sponge")], Flow.WEAKER)

    assert summary == "EFX 400: Service EFX 400, Clean Sponge, flow weaker"
    assert check_summary(EFX, [], None) == "EFX 400: checked"
    assert (
        check_summary(replace(EFX, fittings=(SPRAY_BAR,)), [Done(care=Care.CLEAN, fitting_id="spray_bar")], None)
        == "EFX 400: Clean Spray bar"
    )


def test_disturbed_is_the_last_service_or_biological_clean() -> None:
    assert disturbed(EFX) is None
    assert disturbed(record_check(EFX, date(2026, 12, 1), [Done(care=Care.CLEAN, media_id="sponge")], None)) is None
    assert disturbed(record_check(EFX, date(2026, 12, 2), [Done(care=Care.CLEAN, media_id="ceramic")], None)) == date(
        2026, 12, 2
    )


def test_the_rule_needs_a_filter() -> None:
    assert all(result.rule is not Rule.FILTER for result in evaluate(_facts(), RuleSettings()).results)


def test_the_rule_is_on_course_when_nothing_is_due() -> None:
    fresh = record_check(
        EFX,
        TODAY,
        [Done(care=Care.SERVICE), *(Done(care=Care.REPLACE, media_id=media.id) for media in EFX.media)],
        None,
    )

    [result] = [result for result in evaluate(_facts(fresh), RuleSettings()).results if result.rule is Rule.FILTER]

    assert result.level is Level.ON_COURSE
    assert result.reason == "No filter care is due."


def test_the_rule_acts_on_late_care_and_watches_due_care() -> None:
    [result] = [result for result in evaluate(_facts(EFX), RuleSettings()).results if result.rule is Rule.FILTER]

    assert result.level is Level.ACT
    assert result.reason == (
        "EFX 400: Clean Sponge is late since 19 Dec. EFX 400: Clean Ceramic is late since 19 Dec. "
        "EFX 400: Service EFX 400 was due on 19 Dec. EFX 400: Replace Carbon bag was due on 19 Dec."
    )
    assert result.action == "Do the filter care and record the check."


def test_the_rule_watches_weaker_flow_and_acts_on_weak_flow() -> None:
    fresh = record_check(
        EFX,
        TODAY,
        [Done(care=Care.SERVICE), *(Done(care=Care.REPLACE, media_id=media.id) for media in EFX.media)],
        Flow.WEAKER,
    )

    weaker = evaluate(_facts(fresh), RuleSettings())
    weak = evaluate(_facts(record_check(fresh, TODAY, [], Flow.WEAK)), RuleSettings())

    [result] = [result for result in weaker.results if result.rule is Rule.FILTER]
    assert result.level is Level.WATCH
    assert result.reason == "EFX 400: the flow was weaker at the check on 19 Dec."
    assert result.action == "Rinse the sponges in tank water, and clean the impeller, intake and hoses."
    assert weak.level is Level.ACT


def test_the_rule_watches_ammonia_that_rose_after_a_biological_clean() -> None:
    cleaned = record_check(
        EFX,
        date(2026, 12, 17),
        [Done(care=Care.SERVICE), *(Done(care=Care.REPLACE, media_id=media.id) for media in EFX.media)],
        None,
    )
    readings = (
        Reading(time=datetime(2026, 12, 16, 9, tzinfo=UTC), source="tank", values={"ammonia": 0}),
        Reading(time=datetime(2026, 12, 18, 9, tzinfo=UTC), source="tank", values={"ammonia": 0.25}),
    )

    status = evaluate(_facts(cleaned, readings=readings), RuleSettings())

    [result] = [result for result in status.results if result.rule is Rule.FILTER]
    assert result.level is Level.WATCH
    assert result.reason == "EFX 400: ammonia went from 0 to 0.25 ppm after the filter care on 17 Dec."
    assert result.action == "Leave the filter alone, test again tomorrow, and change water if it passes the limit."


def test_ammonia_long_after_a_clean_is_not_the_filter() -> None:
    cleaned = record_check(
        EFX,
        date(2026, 12, 1),
        [Done(care=Care.SERVICE), *(Done(care=Care.REPLACE, media_id=media.id) for media in EFX.media)],
        None,
    )
    readings = (
        Reading(time=datetime(2026, 11, 30, 9, tzinfo=UTC), source="tank", values={"ammonia": 0}),
        Reading(time=datetime(2026, 12, 18, 9, tzinfo=UTC), source="tank", values={"ammonia": 0.25}),
    )

    status = evaluate(_facts(cleaned, readings=readings), RuleSettings())

    [result] = [result for result in status.results if result.rule is Rule.FILTER]
    assert "ammonia" not in result.reason


def test_held_biological_cleaning_is_not_a_problem() -> None:
    sponge_done = record_check(
        EFX,
        TODAY,
        [Done(care=Care.SERVICE), Done(care=Care.CLEAN, media_id="sponge"), Done(care=Care.REPLACE, media_id="carbon")],
        None,
    )

    [result] = [
        result
        for result in evaluate(_facts(sponge_done, stage=Stage.CYCLING), RuleSettings()).results
        if result.rule is Rule.FILTER
    ]

    assert result.level is Level.ON_COURSE
