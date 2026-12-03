"""The panel reads and changes the Cloud daily credit limit and auto top-up, against a mocked tank-keeper.com."""

from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.util.json import JsonObjectType
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.tankkeeper.cloud import CLOUD_URL
from custom_components.tankkeeper.const import CONF_CLOUD
from custom_components.tankkeeper.websocket import PANEL_COMMANDS

from .common import Panel

LINK = {"installation_id": "inst_1", "key": "tk_live_key", "linked_on": "2026-11-26"}
SETTINGS_URL = f"{CLOUD_URL}/settings"
SETTINGS: dict[str, Any] = {
    "credits": 840,
    "spent_today": 160,
    "daily_cap": 1000,
    "has_card": True,
    "top_up": {"on": False, "below": 1000, "pack": 10, "declined_at": None},
    "choices": {"daily_cap": [500, 1000], "top_up_below": [500, 1000], "packs": [{"dollars": 10, "credits": 9180}]},
}


@pytest.fixture
async def panel(hass_ws_client: WebSocketGenerator, loaded_entry: MockConfigEntry) -> Panel:
    """The panel, signed in as the admin."""
    return Panel(await hass_ws_client())


@pytest.fixture
async def linked(hass: HomeAssistant, loaded_entry: MockConfigEntry) -> MockConfigEntry:
    """The tank, linked to TankKeeper Cloud."""
    hass.config_entries.async_update_entry(loaded_entry, data={**loaded_entry.data, CONF_CLOUD: LINK})
    await hass.async_block_till_done()
    return loaded_entry


def test_the_cloud_settings_are_panel_commands() -> None:
    assert {"tankkeeper/cloud_settings", "tankkeeper/set_cloud_settings"} <= PANEL_COMMANDS


@pytest.mark.usefixtures("linked")
async def test_the_panel_reads_the_settings_with_the_tanks_key(
    panel: Panel, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.get(SETTINGS_URL, json=SETTINGS)

    assert await panel.ok_message("cloud_settings", {}) == SETTINGS
    [(_, _, _, headers)] = aioclient_mock.mock_calls
    assert headers == {"Authorization": "Bearer tk_live_key"}


@pytest.mark.usefixtures("linked")
async def test_the_panel_changes_the_limit_and_auto_top_up(panel: Panel, aioclient_mock: AiohttpClientMocker) -> None:
    top_up: JsonObjectType = {"on": True, "below": 500, "pack": 10}
    change: JsonObjectType = {"daily_cap": 500, "top_up": top_up}
    saved = {**SETTINGS, "daily_cap": 500, "top_up": {**top_up, "declined_at": None}}
    aioclient_mock.put(SETTINGS_URL, json=saved)

    assert await panel.ok_message("set_cloud_settings", change) == saved
    [(_, _, sent, _)] = aioclient_mock.mock_calls
    assert sent == change


@pytest.mark.usefixtures("linked")
async def test_a_change_the_cloud_turns_down_comes_back_with_its_reason(
    panel: Panel, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.put(
        SETTINGS_URL, status=409, json={"error": "no_card", "message": "Save a card on tank-keeper.com first."}
    )

    response = await panel.response("set_cloud_settings", {"top_up": {"on": True, "below": 500, "pack": 10}})

    assert response["error"] == {"code": "cloud", "message": "Save a card on tank-keeper.com first."}


@pytest.mark.usefixtures("linked")
async def test_settings_the_cloud_cannot_give_come_back_with_its_reason(
    panel: Panel, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.get(SETTINGS_URL, status=500, json={})

    response = await panel.response("cloud_settings", {})

    assert response["error"] == {"code": "cloud", "message": "TankKeeper Cloud answered 500"}


@pytest.mark.usefixtures("linked")
@pytest.mark.parametrize(
    "change",
    [{"daily_cap": "500"}, {"top_up": {"on": True}}, {"top_up": {"on": "yes", "below": 500, "pack": 10}}],
)
async def test_a_change_of_the_wrong_shape_never_reaches_the_cloud(
    panel: Panel, aioclient_mock: AiohttpClientMocker, change: dict[str, Any]
) -> None:
    assert await panel.error_message("set_cloud_settings", change) == "invalid_format"
    assert aioclient_mock.mock_calls == []


async def test_an_unlinked_tank_has_no_cloud_settings(panel: Panel, aioclient_mock: AiohttpClientMocker) -> None:
    assert await panel.error_message("cloud_settings", {}) == "not_linked"
    assert await panel.error_message("set_cloud_settings", {"daily_cap": 500}) == "not_linked"
    assert aioclient_mock.mock_calls == []
