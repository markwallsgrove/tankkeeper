"""Late tasks end to end: rolling to today at start and at midnight, missing them, and moving their repeats on."""

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.util.json import JsonValueType
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed

from custom_components.tankkeeper.domain import Collection, Source
from custom_components.tankkeeper.service import TankkeeperService

from .common import Caller, apply, dict_of, list_of, str_of

pytestmark = [pytest.mark.freeze_time("2026-11-26T12:00:00+00:00")]


async def _add(call: Caller, text: str, **args: JsonValueType) -> str:
    applied = await apply(call, await call.ok("add_task", text=text, reason="Plan", **args))
    return str_of(dict_of(list_of(dict_of(applied["history"])["changes"])[0])["record_id"])


async def _at(hass: HomeAssistant, freezer: FrozenDateTimeFactory, moment: str) -> None:
    freezer.move_to(moment)
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)


async def _plan(call: Caller, start: str, end: str) -> list[tuple[str, str, str, str | None]]:
    plan = await call.ok("get_plan", start=start, end=end)
    return [
        (str_of(task["date"]), str_of(task["text"]), str_of(task["state"]), task["due"])  # type: ignore[misc]
        for task in map(dict_of, list_of(plan["tasks"]))
    ]


def _service(entry: MockConfigEntry) -> TankkeeperService:
    service: TankkeeperService = entry.runtime_data
    return service


async def test_a_one_off_left_open_rolls_on_each_midnight_until_done(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory, loaded_entry: MockConfigEntry
) -> None:
    await _add(call, "Clean the glass")

    await _at(hass, freezer, "2026-11-27T00:00:00+00:00")
    await _at(hass, freezer, "2026-11-28T00:00:00+00:00")

    assert await _plan(call, "2026-11-26", "2026-11-28") == [("2026-11-28", "Clean the glass", "open", "2026-11-26")]
    [entry, *_] = _service(loaded_entry).history(Collection.TASKS, None, 1)
    assert entry.source is Source.PLAN
    assert entry.summary == "Move Clean the glass to today"


async def test_a_dose_left_open_is_missed_when_its_next_one_comes_due(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    await _add(call, "Bio-CO2 3.6 ml", every_days=1, slot="dose")

    await _at(hass, freezer, "2026-11-27T00:00:00+00:00")

    assert [state for _, _, state, _ in await _plan(call, "2026-11-26", "2026-11-27")] == ["missed", "open"]


async def test_completing_a_late_weekly_task_drops_its_next_one_when_too_close(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    series_id = await _add(call, "Full test", weekdays=["thu"])
    await _at(hass, freezer, "2026-12-01T00:00:00+00:00")
    await _at(hass, freezer, "2026-12-01T12:00:00+00:00")

    await call.ok("complete_task", task_id=f"{series_id}@2026-11-26")

    plan = await _plan(call, "2026-11-26", "2026-12-10")
    assert [(day, state) for day, _, state, _ in plan] == [("2026-12-01", "complete"), ("2026-12-10", "open")]


async def test_a_late_test_counts_as_done_by_a_test_logged_without_it(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory, loaded_entry: MockConfigEntry
) -> None:
    await _add(call, "Full test", weekdays=["thu"])
    await _at(hass, freezer, "2026-11-28T10:00:00+00:00")
    await call.ok("record_test", values={"ammonia": 0})

    await _at(hass, freezer, "2026-11-30T00:00:00+00:00")

    plan = await _plan(call, "2026-11-26", "2026-12-03")
    assert [(day, state) for day, _, state, _ in plan] == [("2026-11-28", "complete"), ("2026-12-03", "open")]
    [entry, *_] = _service(loaded_entry).history(Collection.TASKS, None, 1)
    assert entry.summary == "Complete Full test from the tests logged"


async def test_nothing_rolls_on_a_day_away(hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory) -> None:
    await _add(call, "Clean the glass")
    await apply(
        call,
        await call.ok("set_away", action="add", start="2026-11-27", end="2026-11-28", reason="Holiday"),
    )

    await _at(hass, freezer, "2026-11-27T00:00:00+00:00")

    assert ("2026-11-26", "Clean the glass", "open", None) in await _plan(call, "2026-11-26", "2026-11-27")
