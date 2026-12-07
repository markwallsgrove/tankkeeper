"""Linking a tank to TankKeeper Cloud in setup and in the options, against a mocked tank-keeper.com."""

import asyncio
from collections.abc import Mapping
from datetime import time
from typing import Any

from freezegun.api import FrozenDateTimeFactory
from homeassistant.config_entries import SOURCE_USER, ConfigEntry, ConfigFlowContext, ConfigFlowResult
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker, AiohttpClientMockResponse
from yarl import URL

from custom_components.tankkeeper.claude import CLAUDE_ID, ClaudeSettings, Model, Trigger
from custom_components.tankkeeper.cloud import CLOUD_URL
from custom_components.tankkeeper.const import CONF_CLOUD, CONF_DOSING_VOLUME, CONF_TANK_NAME, CONF_VOLUME, DOMAIN
from custom_components.tankkeeper.domain import Collection, Source
from custom_components.tankkeeper.service import Actor, TankkeeperService

from .agents import AI_TASK, CLAUDE, FakeClaude

TANK = {CONF_TANK_NAME: "Office", CONF_VOLUME: 80, CONF_DOSING_VOLUME: 72}
CODE = {
    "device_code": "device-secret",
    "user_code": "BCDF-GHJK",
    "verification_uri": "https://tank-keeper.com/link",
    "verification_uri_complete": "https://tank-keeper.com/link?code=BCDF-GHJK",
    "expires_in": 900,
    "interval": 0,
}
LINKED = {"installation_id": "inst_1", "installation_key": "tk_live_key"}
CLOUD_AGENT = "conversation.nano_claude_tankkeeper_cloud"
CLOUD_TASK = "ai_task.nano_claude_tankkeeper_cloud"
LINK = {"installation_id": "inst_1", "key": "tk_live_key", "linked_on": "2026-12-03"}
PANEL = Actor(source=Source.PANEL, user_id=None, conversation_id=None)
REVIEWS = {"review_on": ["test"], "comments": True, "daily_time": "19:00:00", "daily_cap": 12}


def _cloud(aioclient_mock: AiohttpClientMocker, token_status: int = 200, token: Mapping[str, str] = LINKED) -> None:
    aioclient_mock.post(f"{CLOUD_URL}/device/code", json=CODE)
    aioclient_mock.post(f"{CLOUD_URL}/device/token", status=token_status, json=dict(token))


async def _claude_menu(hass: HomeAssistant) -> ConfigFlowResult:
    flow = hass.config_entries.flow
    result = await flow.async_init(DOMAIN, context=ConfigFlowContext(source=SOURCE_USER))
    result = await flow.async_configure(result["flow_id"], dict(TANK))
    result = await flow.async_configure(result["flow_id"], {"next_step_id": "water"})
    result = await flow.async_configure(result["flow_id"], {})
    for step in ("contents", "light", "reminders", "claude"):
        result = await flow.async_configure(result["flow_id"], {"next_step_id": step})
    return result


async def _link(hass: HomeAssistant, menu: ConfigFlowResult, options: bool = False) -> ConfigFlowResult:
    """Pick TankKeeper Cloud, check the code shows, and wait for tank-keeper.com's answer."""
    flow = hass.config_entries.options if options else hass.config_entries.flow
    progress = await flow.async_configure(menu["flow_id"], {"next_step_id": "cloud"})
    assert progress["type"] is FlowResultType.SHOW_PROGRESS
    assert progress["step_id"] == "link"
    assert progress["progress_action"] == "link"
    assert progress["description_placeholders"] == {
        "code": "BCDF-GHJK",
        "url": "https://tank-keeper.com/link?code=BCDF-GHJK",
    }
    await hass.async_block_till_done()
    return await flow.async_configure(progress["flow_id"])


def _service(entry: ConfigEntry) -> TankkeeperService:
    service: TankkeeperService = entry.runtime_data
    return service


async def test_setup_offers_the_cloud_first(hass: HomeAssistant) -> None:
    menu = await _claude_menu(hass)

    assert menu["step_id"] == "claude"
    assert menu["menu_options"] == ["cloud", "set_claude", "finish"]


async def test_setup_links_the_tank_and_keeps_the_key_out_of_the_history(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, freezer: FrozenDateTimeFactory
) -> None:
    freezer.move_to("2026-12-03 10:00:00+00:00")
    _cloud(aioclient_mock)

    form = await _link(hass, await _claude_menu(hass))
    assert form["type"] is FlowResultType.FORM
    assert form["step_id"] == "cloud_settings"
    result = await hass.config_entries.flow.async_configure(
        form["flow_id"], {"chat_model": "opus", "review_model": "sonnet", **REVIEWS}
    )
    await hass.async_block_till_done()

    assert result["type"] is FlowResultType.CREATE_ENTRY
    [entry] = hass.config_entries.async_entries(DOMAIN)
    assert entry.data == {**TANK, CONF_CLOUD: LINK}
    assert aioclient_mock.mock_calls[0][2] == {"name": "Home Assistant (Office)"}
    service = _service(entry)
    assert service.claude() == ClaudeSettings(
        review_on=(Trigger.TEST,), comments=True, daily_time=time(19), chat_model=Model.OPUS
    )
    assert "tk_live_key" not in str([entry.changes for entry in service.history(None, None, 10)])


async def test_setup_keeps_showing_the_code_until_the_owner_answers(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    approved = asyncio.Event()

    async def answer(method: str, url: URL, data: Any) -> AiohttpClientMockResponse:
        await approved.wait()
        return AiohttpClientMockResponse(method, url, json=LINKED)

    aioclient_mock.post(f"{CLOUD_URL}/device/code", json=CODE)
    aioclient_mock.post(f"{CLOUD_URL}/device/token", side_effect=answer)
    menu = await _claude_menu(hass)
    await hass.config_entries.flow.async_configure(menu["flow_id"], {"next_step_id": "cloud"})

    waiting = await hass.config_entries.flow.async_configure(menu["flow_id"])
    assert waiting["type"] is FlowResultType.SHOW_PROGRESS
    approved.set()
    await hass.async_block_till_done()

    form = await hass.config_entries.flow.async_configure(menu["flow_id"])
    assert form["step_id"] == "cloud_settings"


async def test_setup_says_why_the_cloud_settings_cannot_be_stored(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    _cloud(aioclient_mock)
    form = await _link(hass, await _claude_menu(hass))

    result = await hass.config_entries.flow.async_configure(
        form["flow_id"], {"chat_model": "sonnet", "review_model": "sonnet", **REVIEWS, "daily_time": "19:00:15"}
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "invalid_claude"}
    assert result["description_placeholders"] == {"error": "'19:00:15' is not a time in HH:MM"}


@pytest.mark.parametrize(
    ("status", "token", "step"),
    [
        (400, {"error": "expired_token"}, "link_expired"),
        (400, {"error": "access_denied"}, "link_denied"),
        (500, {"error": "server_error"}, "link_failed"),
    ],
)
async def test_setup_says_why_the_link_was_not_made_and_offers_a_new_code(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, status: int, token: dict[str, str], step: str
) -> None:
    _cloud(aioclient_mock, status, token)

    result = await _link(hass, await _claude_menu(hass))

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == step
    assert result["menu_options"] == ["cloud", "claude"]
    back = await hass.config_entries.flow.async_configure(result["flow_id"], {"next_step_id": "claude"})
    assert back["step_id"] == "claude"
    again = await hass.config_entries.flow.async_configure(result["flow_id"], {"next_step_id": "cloud"})
    assert again["type"] is FlowResultType.SHOW_PROGRESS


async def test_setup_says_when_the_cloud_gives_no_code(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(f"{CLOUD_URL}/device/code", status=503, json={})
    menu = await _claude_menu(hass)

    result = await hass.config_entries.flow.async_configure(menu["flow_id"], {"next_step_id": "cloud"})

    assert result["type"] is FlowResultType.MENU
    assert result["step_id"] == "link_failed"


async def _options(hass: HomeAssistant, entry: MockConfigEntry) -> ConfigFlowResult:
    menu = await hass.config_entries.options.async_init(entry.entry_id)
    return await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "claude"})


async def _linked(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    """Link the tank, then wait for the reload that adds the Cloud entities."""
    hass.config_entries.async_update_entry(entry, data={**entry.data, CONF_CLOUD: LINK})
    await hass.async_block_till_done()
    assert hass.states.get(CLOUD_AGENT) is not None
    assert hass.states.get(CLOUD_TASK) is not None


async def test_options_offer_the_integration_or_the_cloud_without_a_link(
    hass: HomeAssistant, loaded_entry: MockConfigEntry
) -> None:
    menu = await _options(hass, loaded_entry)

    assert menu["step_id"] == "claude"
    assert menu["menu_options"] == ["set_claude", "cloud"]


async def test_options_link_the_tank_and_clear_the_agent(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    claude: FakeClaude,
    freezer: FrozenDateTimeFactory,
) -> None:
    freezer.move_to("2026-12-03 10:00:00+00:00")
    service = _service(loaded_entry)
    await service.async_set(
        service.claude_targets(ClaudeSettings(agent=CLAUDE, ai_task=AI_TASK)),
        PANEL,
        "Choose the agent",
    )
    _cloud(aioclient_mock)

    form = await _link(hass, await _options(hass, loaded_entry), options=True)
    assert form["step_id"] == "cloud_settings"
    result = await hass.config_entries.options.async_configure(
        form["flow_id"], {"chat_model": "sonnet", "review_model": "sonnet", **REVIEWS}
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert loaded_entry.data[CONF_CLOUD] == LINK
    assert aioclient_mock.mock_calls[0][2] == {"name": "Home Assistant (Nano)"}
    assert service.claude() == ClaudeSettings(
        review_on=(Trigger.TEST,), comments=True, daily_time=time(19), review_model=Model.SONNET
    )
    [latest, chosen] = service.history(Collection.SETTINGS, CLAUDE_ID, 2)
    assert chosen.changes[0].after == ClaudeSettings(agent=CLAUDE, ai_task=AI_TASK).to_json()
    assert latest.summary == "Change the Claude settings"


async def test_options_link_the_tank_even_when_the_settings_stay_the_same(
    hass: HomeAssistant,
    loaded_entry: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    freezer: FrozenDateTimeFactory,
) -> None:
    freezer.move_to("2026-12-03 10:00:00+00:00")
    _cloud(aioclient_mock)

    form = await _link(hass, await _options(hass, loaded_entry), options=True)
    result = await hass.config_entries.options.async_configure(
        form["flow_id"], {"chat_model": "sonnet", "review_model": "sonnet", **_values(ClaudeSettings())}
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert loaded_entry.data[CONF_CLOUD] == LINK
    assert _service(loaded_entry).history(Collection.SETTINGS, CLAUDE_ID, 1) == []
    await hass.async_block_till_done()
    assert hass.states.get(CLOUD_AGENT) is not None


async def test_options_say_why_the_link_was_not_made(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    _cloud(aioclient_mock, 400, {"error": "access_denied"})

    result = await _link(hass, await _options(hass, loaded_entry), options=True)

    assert result["step_id"] == "link_denied"
    assert result["menu_options"] == ["cloud", "claude"]
    assert CONF_CLOUD not in loaded_entry.data


@pytest.mark.parametrize(("status", "step"), [(400, "link_expired"), (500, "link_failed")])
async def test_options_offer_a_new_code_when_the_link_fails(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, aioclient_mock: AiohttpClientMocker, status: int, step: str
) -> None:
    _cloud(aioclient_mock, status, {"error": "expired_token" if status == 400 else "server_error"})

    result = await _link(hass, await _options(hass, loaded_entry), options=True)

    assert result["step_id"] == step


async def test_options_show_the_link_and_what_can_change(hass: HomeAssistant, loaded_entry: MockConfigEntry) -> None:
    await _linked(hass, loaded_entry)

    menu = await _options(hass, loaded_entry)

    assert menu["step_id"] == "cloud_linked"
    assert menu["menu_options"] == ["cloud_settings", "use_integration", "unlink"]
    assert menu["description_placeholders"] == {"since": "3 Dec 2026"}


async def test_options_change_the_models(hass: HomeAssistant, loaded_entry: MockConfigEntry) -> None:
    await _linked(hass, loaded_entry)
    menu = await _options(hass, loaded_entry)
    form = await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "cloud_settings"})
    assert _suggested(form)["chat_model"] == "sonnet"

    result = await hass.config_entries.options.async_configure(
        form["flow_id"], {"chat_model": "haiku", "review_model": "opus", **_values(ClaudeSettings())}
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    settings = _service(loaded_entry).claude()
    assert (settings.chat_model, settings.review_model) == (Model.HAIKU, Model.OPUS)
    assert loaded_entry.data[CONF_CLOUD] == LINK


async def test_options_with_the_same_models_change_nothing(hass: HomeAssistant, loaded_entry: MockConfigEntry) -> None:
    await _linked(hass, loaded_entry)
    menu = await _options(hass, loaded_entry)
    form = await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "cloud_settings"})

    result = await hass.config_entries.options.async_configure(
        form["flow_id"], {"chat_model": "sonnet", "review_model": "sonnet", **_values(ClaudeSettings())}
    )

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "nothing_changed"


async def test_options_say_why_the_cloud_settings_cannot_be_stored(
    hass: HomeAssistant, loaded_entry: MockConfigEntry
) -> None:
    await _linked(hass, loaded_entry)
    menu = await _options(hass, loaded_entry)
    form = await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "cloud_settings"})

    result = await hass.config_entries.options.async_configure(
        form["flow_id"], {"chat_model": "sonnet", "review_model": "sonnet", **REVIEWS, "daily_time": "19:00:15"}
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "invalid_claude"}
    assert result["description_placeholders"] == {"error": "'19:00:15' is not a time in HH:MM"}


async def test_unlink_revokes_the_key_and_forgets_it(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    await _linked(hass, loaded_entry)
    aioclient_mock.delete(f"{CLOUD_URL}/installation", status=204)
    menu = await _options(hass, loaded_entry)

    result = await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "unlink"})

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert CONF_CLOUD not in loaded_entry.data
    assert aioclient_mock.mock_calls[0][3] == {"Authorization": "Bearer tk_live_key"}
    await hass.async_block_till_done()
    assert hass.states.get(CLOUD_AGENT) is None
    assert hass.states.get(CLOUD_TASK) is None


async def test_switching_to_the_integration_unlinks_and_shows_its_settings(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    await _linked(hass, loaded_entry)
    aioclient_mock.delete(f"{CLOUD_URL}/installation", status=204)
    menu = await _options(hass, loaded_entry)

    form = await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "use_integration"})

    assert form["type"] is FlowResultType.FORM
    assert form["step_id"] == "set_claude"
    assert CONF_CLOUD not in loaded_entry.data
    await hass.async_block_till_done()


async def test_unlink_keeps_the_key_when_the_cloud_cannot_revoke_it(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    await _linked(hass, loaded_entry)
    aioclient_mock.delete(f"{CLOUD_URL}/installation", status=500)
    menu = await _options(hass, loaded_entry)

    result = await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "unlink"})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "cloud_error"
    assert result["description_placeholders"] == {"error": "TankKeeper Cloud answered 500"}
    assert loaded_entry.data[CONF_CLOUD] == LINK


async def test_switching_to_the_integration_keeps_the_key_when_the_cloud_cannot_revoke_it(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    await _linked(hass, loaded_entry)
    aioclient_mock.delete(f"{CLOUD_URL}/installation", status=500)
    menu = await _options(hass, loaded_entry)

    result = await hass.config_entries.options.async_configure(menu["flow_id"], {"next_step_id": "use_integration"})

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "cloud_error"
    assert loaded_entry.data[CONF_CLOUD] == LINK


async def test_unlink_after_another_window_unlinked_changes_nothing_more(
    hass: HomeAssistant, loaded_entry: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    await _linked(hass, loaded_entry)
    aioclient_mock.delete(f"{CLOUD_URL}/installation", status=204)
    first = await _options(hass, loaded_entry)
    second = await _options(hass, loaded_entry)
    await hass.config_entries.options.async_configure(first["flow_id"], {"next_step_id": "unlink"})

    result = await hass.config_entries.options.async_configure(second["flow_id"], {"next_step_id": "unlink"})

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert len(aioclient_mock.mock_calls) == 1
    await hass.async_block_till_done()


def _values(settings: ClaudeSettings) -> dict[str, object]:
    json = settings.to_json()
    return {key: json[key] for key in ("review_on", "comments", "daily_cap")}


def _suggested(form: ConfigFlowResult) -> dict[str, object]:
    schema = form["data_schema"]
    assert schema is not None
    return {str(key): key.description["suggested_value"] for key in schema.schema if key.description}
