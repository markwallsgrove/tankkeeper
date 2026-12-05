"""get_feeding, set_feeding and record_feed, and the feeding reminders with Fed, Food left and Skip."""

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import Context, HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.util.json import JsonObjectType
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
    async_mock_service,
)

from custom_components.tankkeeper.domain import Collection
from custom_components.tankkeeper.service import TankkeeperService

from .common import PLUG, PLUG_HELPERS, Caller, Devices, apply, dict_of, list_of, str_of

pytestmark = [pytest.mark.freeze_time("2026-12-03T08:00:00+00:00")]

PHONE = "mobile_app_phone"


@pytest.fixture
def phone(hass: HomeAssistant) -> list[ServiceCall]:
    return async_mock_service(hass, "notify", PHONE)


async def _light(call: Caller) -> None:
    await apply(
        call,
        await call.ok(
            "set_light",
            action="add",
            entity_id=PLUG,
            model="LED",
            on="12:00",
            off="20:00",
            reason="Light",
            **PLUG_HELPERS,
        ),
    )
    await call.hass.async_block_till_done(wait_background_tasks=True)


async def _on(call: Caller, plugs: Devices) -> None:
    plugs.add(PLUG)
    await _light(call)
    await apply(call, await call.ok("set_reminders", notify=[PHONE], reason="Phone"))
    await apply(call, await call.ok("set_feeding", enabled=True, reason="Fish arrived"))


async def _at(hass: HomeAssistant, freezer: FrozenDateTimeFactory, moment: str) -> None:
    freezer.move_to(moment)
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)


async def _test(call: Caller, time: str, nitrate: float) -> None:
    await call.ok("record_test", time=time, values={"nitrate": nitrate})


def _feeding(sent: list[ServiceCall]) -> list[JsonObjectType]:
    return [dict(item.data) for item in sent if str(item.data.get("title", "")).endswith(": feeding")]


async def test_feeding_starts_off_and_shows_no_meals(call: Caller) -> None:
    result = await call.ok("get_feeding")

    assert result["enabled"] is False
    assert result["meals_today"] == []
    assert dict_of(result["signs"])["too_much"] is False


async def test_turning_feeding_on_is_a_proposal(call: Caller, plugs: Devices) -> None:
    plugs.add(PLUG)
    await _light(call)
    proposal = await call.ok("set_feeding", enabled=True, reason="Fish arrived")

    assert proposal["summary"] == "Turn feeding reminders on"
    assert (await call.ok("get_feeding"))["enabled"] is False
    await apply(call, proposal)
    result = await call.ok("get_feeding")

    assert result["enabled"] is True
    assert [dict_of(meal)["time"] for meal in list_of(result["meals_today"])] == ["12:30", "19:30"]
    off = await call.ok("set_feeding", enabled=False, reason="Fish moved")
    assert off["summary"] == "Turn feeding reminders off"


async def test_changing_the_meals(call: Caller) -> None:
    proposal = await call.ok(
        "set_feeding",
        meals=[{"anchor": "light_on", "offset_minutes": 60, "food": "Pellets", "amount": "3 pellets"}],
        fast_days=["sat", "sun"],
        reason="One meal",
    )

    assert proposal["summary"] == "Change feeding"
    await apply(call, proposal)
    result = await call.ok("get_feeding")
    assert result["meals"] == [{"anchor": "light_on", "offset_minutes": 60, "food": "Pellets", "amount": "3 pellets"}]
    assert result["fast_days"] == ["sat", "sun"]
    assert await call.error("set_feeding", fast_days=["sat", "sun"], reason="Same") == "nothing_to_change"
    assert (
        await call.error("set_feeding", fast_days=["mon", "tue", "wed", "thu", "fri", "sat", "sun"], reason="All")
        == "invalid_input"
    )


async def test_recording_a_meal_replaces_the_answer(
    call: Caller, plugs: Devices, phone: list[ServiceCall], loaded_entry: MockConfigEntry
) -> None:
    await _on(call, plugs)
    await call.ok("record_feed", meal=0, outcome="eaten")
    await call.ok("record_feed", meal=0, outcome="food_left", notes="Two flakes sank")

    meals = list_of((await call.ok("get_feeding"))["meals_today"])
    service: TankkeeperService = loaded_entry.runtime_data
    feeds = [entry for entry in service.records(Collection.LOG).values() if entry.get("kind") == "feed"]

    assert [dict_of(meal)["outcome"] for meal in meals] == ["food_left", None]
    assert len(feeds) == 1
    assert feeds[0]["notes"] == "Two flakes sank"
    assert await call.error("record_feed", meal=3, outcome="eaten") == "not_found"


async def test_reminders_come_at_each_meal(
    hass: HomeAssistant, call: Caller, plugs: Devices, phone: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _on(call, plugs)

    await _at(hass, freezer, "2026-12-03T12:29:00+00:00")
    assert _feeding(phone) == []
    await _at(hass, freezer, "2026-12-03T12:30:00+00:00")
    assert _feeding(phone) == [
        {
            "message": "Feed Flakes, What they eat in 2 minutes.",
            "title": "Nano: feeding",
            "data": {
                "tag": "tankkeeper-feed-2026-12-03-0",
                "actions": [
                    {"action": "TANKKEEPER_FEED_EATEN|2026-12-03|0", "title": "Fed"},
                    {"action": "TANKKEEPER_FEED_FOOD_LEFT|2026-12-03|0", "title": "Food left"},
                    {"action": "TANKKEEPER_FEED_SKIPPED|2026-12-03|0", "title": "Skip"},
                ],
            },
        }
    ]
    await _at(hass, freezer, "2026-12-03T19:30:00+00:00")
    assert len(_feeding(phone)) == 2
    phone.clear()
    await _at(hass, freezer, "2026-12-06T12:30:00+00:00")
    assert _feeding(phone) == []


async def test_a_reminder_says_feed_less_when_nitrate_climbs(
    hass: HomeAssistant, call: Caller, plugs: Devices, phone: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _on(call, plugs)
    await _test(call, "2026-11-27T09:00:00+00:00", 40)
    await _test(call, "2026-12-01T09:00:00+00:00", 52)

    await _at(hass, freezer, "2026-12-03T12:30:00+00:00")
    status = await call.ok("get_status")

    assert str_of(_feeding(phone)[0]["message"]).startswith("Feed less than usual. Nitrate rose 3 ppm a day")
    assert {"rule": "feeding", "level": "watch"}.items() <= dict_of(list_of(status["rules"])[-1]).items()


async def test_a_reminder_action_records_the_meal(
    hass: HomeAssistant, call: Caller, plugs: Devices, phone: list[ServiceCall]
) -> None:
    await _on(call, plugs)

    hass.bus.async_fire(
        "mobile_app_notification_action",
        {"action": "TANKKEEPER_FEED_FOOD_LEFT|2026-12-03|1"},
        context=Context(user_id="u1"),
    )
    hass.bus.async_fire("mobile_app_notification_action", {"action": "TANKKEEPER_FEED_EATEN|2026-12-06|0"})
    hass.bus.async_fire("mobile_app_notification_action", {"action": "TANKKEEPER_COMPLETE|task"})
    await hass.async_block_till_done(wait_background_tasks=True)

    meals = list_of((await call.ok("get_feeding"))["meals_today"])
    assert [dict_of(meal)["outcome"] for meal in meals] == [None, "food_left"]


async def test_a_failing_phone_does_not_stop_the_reminders(
    hass: HomeAssistant, call: Caller, plugs: Devices, freezer: FrozenDateTimeFactory
) -> None:
    async def broken(_: ServiceCall) -> None:
        raise HomeAssistantError("offline")

    hass.services.async_register("notify", PHONE, broken)
    await _on(call, plugs)

    await _at(hass, freezer, "2026-12-03T12:30:00+00:00")

    assert (await call.ok("get_feeding"))["enabled"] is True


async def test_turning_feeding_off_stops_the_reminders(
    hass: HomeAssistant, call: Caller, plugs: Devices, phone: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _on(call, plugs)
    await apply(call, await call.ok("set_feeding", enabled=False, reason="Fish moved"))

    await _at(hass, freezer, "2026-12-03T12:30:00+00:00")
    await _at(hass, freezer, "2026-12-04T00:00:00+00:00")
    await _at(hass, freezer, "2026-12-04T12:30:00+00:00")

    assert _feeding(phone) == []
