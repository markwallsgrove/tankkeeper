"""Away periods end to end: the tools, the plan, reminders, the evening message and the away sensor."""

from freezegun.api import FrozenDateTimeFactory
from homeassistant.const import STATE_OFF, STATE_ON
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.json import JsonObjectType
import pytest
from pytest_homeassistant_custom_component.common import async_fire_time_changed, async_mock_service

from .agents import AI_TASK, CAMERA, Answer, FakeClaude, async_add_camera
from .common import Caller, apply, dict_of, list_of, str_of

pytestmark = [pytest.mark.freeze_time("2026-12-08T12:00:00+00:00")]

AWAY = "binary_sensor.nano_away"


async def _task(call: Caller, text: str, day: str) -> str:
    applied = await apply(call, await call.ok("add_task", text=text, date=day, reason="Plan"))
    change = dict_of(list_of(dict_of(applied["history"])["changes"])[0])
    return str_of(change["record_id"])


async def _plan(call: Caller) -> list[tuple[str, str, str]]:
    plan = await call.ok("get_plan", start="2026-12-08", end="2026-12-22")
    return sorted(
        (str_of(task["date"]), str_of(task["text"]), str_of(task["state"]))
        for task in map(dict_of, list_of(plan["tasks"]))
    )


async def _away(call: Caller, **args: object) -> JsonObjectType:
    return await apply(
        call,
        await call.ok(
            "set_away",
            action="add",
            start="2026-12-14",
            end="2026-12-18",
            note="Nobody visiting",
            reason="Holiday",
            **args,  # type: ignore[arg-type]
        ),
    )


async def _fire(hass: HomeAssistant, freezer: FrozenDateTimeFactory, moment: str) -> None:
    freezer.move_to(moment)
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)


async def test_adding_an_away_period_moves_the_plan_out_of_it(call: Caller) -> None:
    for name in ("Bio-CO2", "Easy-Life"):
        await apply(call, await call.ok("add_product", name=name, reason="Dosing"))
    await _task(call, "Bio-CO2 3.6 ml", "2026-12-15")
    await _task(call, "Easy-Life 2 ml", "2026-12-17")
    await _task(call, "Full test", "2026-12-16")
    await _task(call, "Rinse sponge", "2026-12-14")
    await _task(call, "Water change 25%", "2026-12-12")

    await _away(call, prep=["Check the light timer"], catch_up=["Full test"])

    assert await _plan(call) == [
        ("2026-12-12", "Water change 25%", "open"),
        ("2026-12-13", "Bio-CO2 3.6 ml", "open"),
        ("2026-12-13", "Check the light timer", "open"),
        ("2026-12-16", "Full test", "skip"),
        ("2026-12-19", "Easy-Life 2 ml", "open"),
        ("2026-12-19", "Full test", "open"),
        ("2026-12-19", "Rinse sponge", "open"),
    ]
    [period] = list_of((await call.ok("list_away"))["away"])
    assert {key: value for key, value in dict_of(period).items() if key not in {"id", "tasks_changed", "changes"}} == {
        "start": "2026-12-14",
        "end": "2026-12-18",
        "note": "Nobody visiting",
        "last_home": "2026-12-13",
        "first_back": "2026-12-19",
    }
    moves = sorted(
        (str(c["from"]), str(c["to"]), str(c["text"])) for c in map(dict_of, list_of(dict_of(period)["changes"]))
    )
    assert moves == [
        ("2026-12-14", "2026-12-19", "Rinse sponge"),
        ("2026-12-15", "2026-12-13", "Bio-CO2 3.6 ml"),
        ("2026-12-16", "2026-12-16", "Full test"),
        ("2026-12-17", "2026-12-19", "Easy-Life 2 ml"),
        ("None", "2026-12-13", "Check the light timer"),
        ("None", "2026-12-19", "Full test"),
    ]


async def test_removing_an_away_period_puts_the_plan_back(call: Caller) -> None:
    await apply(call, await call.ok("add_product", name="Bio-CO2", reason="Dosing"))
    await _task(call, "Bio-CO2 3.6 ml", "2026-12-15")
    await _task(call, "Full test", "2026-12-16")
    before = await _plan(call)
    await _away(call, catch_up=["Full test"])
    [period] = list_of((await call.ok("list_away"))["away"])

    await apply(call, await call.ok("set_away", action="remove", away_id=dict_of(period)["id"], reason="Cancelled"))

    assert await _plan(call) == before
    assert (await call.ok("list_away"))["away"] == []


async def test_changing_an_away_period_plans_from_the_original_tasks(call: Caller) -> None:
    await apply(call, await call.ok("add_product", name="Bio-CO2", reason="Dosing"))
    await _task(call, "Bio-CO2 3.6 ml", "2026-12-15")
    await _away(call)
    [period] = list_of((await call.ok("list_away"))["away"])

    await apply(
        call,
        await call.ok("set_away", action="update", away_id=dict_of(period)["id"], start="2026-12-16", reason="Later"),
    )

    assert await _plan(call) == [("2026-12-15", "Bio-CO2 3.6 ml", "open")]


async def test_changing_an_away_period_takes_away_its_old_prep_tasks(call: Caller) -> None:
    await _away(call, prep=["Check the light timer"])
    [period] = list_of((await call.ok("list_away"))["away"])

    await apply(
        call,
        await call.ok("set_away", action="update", away_id=dict_of(period)["id"], end="2026-12-19", reason="Longer"),
    )

    assert await _plan(call) == []
    [changed] = list_of((await call.ok("list_away"))["away"])
    assert dict_of(changed)["note"] == "Nobody visiting"


async def test_a_preview_says_what_would_change_and_changes_nothing(call: Caller) -> None:
    await apply(call, await call.ok("add_product", name="Bio-CO2", reason="Dosing"))
    task_id = await _task(call, "Bio-CO2 3.6 ml", "2026-12-15")
    before = await _plan(call)

    preview = await call.ok(
        "set_away", action="add", start="2026-12-14", end="2026-12-18", preview=True, reason="Holiday"
    )

    assert preview["summary"] == "Add away 2026-12-14 to 2026-12-18, changing 1 task"
    [away, task] = map(dict_of, list_of(preview["changes"]))
    assert (away["collection"], away["before"]) == ("away", None)
    assert (task["record_id"], dict_of(task["before"])["date"], dict_of(task["after"])["date"]) == (
        task_id,
        "2026-12-15",
        "2026-12-13",
    )
    assert await _plan(call) == before
    assert (await call.ok("list_away"))["away"] == []
    assert (await call.ok("list_proposals"))["proposals"] == []


async def test_a_preview_of_a_removal_changes_nothing(call: Caller) -> None:
    await _away(call)
    [period] = list_of((await call.ok("list_away"))["away"])

    preview = await call.ok(
        "set_away", action="remove", away_id=dict_of(period)["id"], preview=True, reason="Cancelled"
    )

    [away] = map(dict_of, list_of(preview["changes"]))
    assert (away["after"], preview["preview"]) == (None, True)
    assert len(list_of((await call.ok("list_away"))["away"])) == 1


async def test_a_new_away_period_needs_both_days(call: Caller) -> None:
    assert await call.error("set_away", action="add", start="2026-12-14", reason="Holiday") == "invalid_input"


async def test_an_overlapping_period_is_refused(call: Caller) -> None:
    await _away(call)

    assert (
        await call.error("set_away", action="add", start="2026-12-18", end="2026-12-20", reason="Again")
        == "invalid_input"
    )


async def test_an_away_period_waits_for_the_owner(call: Caller) -> None:
    proposal = await call.ok("set_away", action="add", start="2026-12-14", end="2026-12-18", reason="Holiday")

    assert "code" in proposal
    assert (await call.ok("list_away"))["away"] == []


async def test_the_sensor_is_on_while_away(hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory) -> None:
    await _away(call)
    assert hass.states.get(AWAY).state == STATE_OFF  # type: ignore[union-attr]

    await _fire(hass, freezer, "2026-12-14T00:00:01+00:00")

    state = hass.states.get(AWAY)
    assert state is not None
    assert state.state == STATE_ON
    assert state.attributes["end"] == "2026-12-18"


async def test_no_reminders_go_out_while_away(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    phone: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_phone")
    await apply(call, await call.ok("set_reminders", notify=["mobile_app_phone"], reason="Phone"))
    await _task(call, "Rinse sponge", "2026-12-13")
    await _away(call)

    for moment in ("2026-12-14T09:00:00+00:00", "2026-12-14T21:00:00+00:00", "2026-12-15T09:00:00+00:00"):
        await _fire(hass, freezer, moment)

    assert phone == []


async def test_the_evening_message_goes_out_while_away(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    tablet: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_tablet")
    await apply(call, await call.ok("set_reminders", status_notify=["mobile_app_tablet"], reason="Tablet"))
    await _away(call)

    await _fire(hass, freezer, "2026-12-13T20:05:00+00:00")
    await _fire(hass, freezer, "2026-12-15T20:05:00+00:00")

    [message] = tablet
    assert message.data["title"] == "Nano: away"
    assert message.data["message"] == "Away day 2 of 5, back Sat 19 Dec.\nStatus: On course."
    assert "image" not in dict_of(message.data["data"])


async def test_the_evening_message_shows_todays_photo_and_skips_a_failing_device(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    async_mock_service(hass, "notify", "broken", raise_exception=HomeAssistantError("Offline"))
    tablet: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_tablet")
    await async_add_camera(hass)
    await apply(call, await call.ok("set_camera", camera=CAMERA, check_time="", reason="Camera"))
    await apply(call, await call.ok("set_claude", ai_task=AI_TASK, reason="Photo checks"))
    await apply(call, await call.ok("set_reminders", status_notify=["broken", "mobile_app_tablet"], reason="Devices"))
    await _away(call)
    freezer.move_to("2026-12-15T12:00:00+00:00")
    claude.ai_task.answers.append(Answer(data={"summary": "The tank looks clear.", "issue": False}))
    check = await call.ok("check_now")
    tablet.clear()

    await _fire(hass, freezer, "2026-12-15T20:05:00+00:00")

    [message] = tablet
    assert dict_of(message.data["data"])["image"] == f"/api/tankkeeper/photos/{str_of(check['id'])}"


async def test_a_water_change_is_announced_the_day_before(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    phone: list[ServiceCall] = async_mock_service(hass, "notify", "mobile_app_phone")
    await apply(call, await call.ok("set_reminders", notify=["mobile_app_phone"], reason="Phone"))
    await apply(
        call,
        await call.ok(
            "add_product",
            name="Easy-Life Fluid Filter Medium",
            purpose="Water conditioner",
            label_amount_ml=10,
            label_per_litres=100,
            reason="Conditioner",
        ),
    )
    await _task(call, "Water change 25%", "2026-12-10")

    await _fire(hass, freezer, "2026-12-09T09:00:00+00:00")

    assert [call.data["message"] for call in phone] == ["Water change tomorrow: prepare 13.5 L, conditioner 1.4 ml"]
