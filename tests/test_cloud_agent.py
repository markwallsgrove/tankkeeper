"""While the tank is linked, chat, reviews and photo checks go to Claude through TankKeeper Cloud."""

from base64 import b64encode
from collections.abc import Callable
from http import HTTPStatus
from pathlib import Path
from typing import Any

from freezegun.api import FrozenDateTimeFactory
from homeassistant.components import ai_task, conversation
from homeassistant.const import MATCH_ALL
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker, AiohttpClientMockResponse
import voluptuous as vol
from yarl import URL

from custom_components.tankkeeper.claude import CLOUD_MODEL_NOTE, ClaudeSettings
from custom_components.tankkeeper.cloud import CLOUD_URL, MODEL_IDS
from custom_components.tankkeeper.cloud_llm import CUT_SHORT, MAX_TOKENS, MAX_TOOL_ITERATIONS, STOPPED
from custom_components.tankkeeper.const import CONF_CLOUD
from custom_components.tankkeeper.reviewer import DELAY_SECONDS

from .agents import CAMERA, PHOTO, async_add_camera
from .common import Caller, apply, dict_of, list_of

pytestmark = [pytest.mark.freeze_time("2026-11-26T08:00:00+00:00")]

LINK = {"installation_id": "inst_1", "key": "tk_live_key", "linked_on": "2026-11-26"}
CLOUD_AGENT = "conversation.nano_claude_tankkeeper_cloud"
CLOUD_TASK = "ai_task.nano_claude_tankkeeper_cloud"
MESSAGES = f"{CLOUD_URL}/messages"
ASK_TANK = {"type": "tool_use", "id": "toolu_1", "name": "tankkeeper__get_tank", "input": {}}


@pytest.fixture
async def linked(hass: HomeAssistant, loaded_entry: MockConfigEntry) -> MockConfigEntry:
    """The tank, linked to TankKeeper Cloud and reloaded with the Cloud entities."""
    hass.config_entries.async_update_entry(loaded_entry, data={**loaded_entry.data, CONF_CLOUD: LINK})
    await hass.async_block_till_done()
    return loaded_entry


def _replies(*replies: tuple[int, dict[str, Any]]) -> Callable[..., Any]:
    """A side effect that gives each reply in turn, then the last one again."""
    queue = list(replies)

    async def reply(method: str, url: URL, data: Any) -> AiohttpClientMockResponse:
        status, body = queue.pop(0) if len(queue) > 1 else queue[0]
        return AiohttpClientMockResponse(method, url, status=HTTPStatus(status), json=body)

    return reply


def _said(*content: dict[str, Any], stop_reason: str = "end_turn") -> tuple[int, dict[str, Any]]:
    """The cloud's answer when Claude replies with these blocks."""
    message = {"role": "assistant", "content": list(content), "stop_reason": stop_reason}
    return 200, {"message": message, "credits": 3, "balance": 997, "spent_today": 3}


def _text(text: str) -> dict[str, Any]:
    return {"type": "text", "text": text}


def _sent(aioclient_mock: AiohttpClientMocker) -> list[dict[str, Any]]:
    """The bodies TankKeeper sent to the cloud's Messages API."""
    return [data for method, url, data, _ in aioclient_mock.mock_calls if str(url) == MESSAGES]


async def _say(hass: HomeAssistant, text: str, conversation_id: str | None = None) -> conversation.ConversationResult:
    return await conversation.async_converse(
        hass, text, conversation_id, Context(user_id="u1"), language="en", agent_id=CLOUD_AGENT
    )


async def _task(hass: HomeAssistant, **args: Any) -> ai_task.GenDataTaskResult:
    return await ai_task.async_generate_data(hass, task_name="Tidy", entity_id=CLOUD_TASK, instructions="Tidy", **args)


async def test_a_renamed_tank_sends_its_new_name(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text("Hello."))))
    hass.config_entries.async_update_entry(linked, title="Lounge")

    await _say(hass, "Hi")

    [sent] = _sent(aioclient_mock)
    assert sent["tank_name"] == "Lounge"


async def test_a_long_tank_name_is_cut_and_a_blank_one_left_out(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text("Hello.")), _said(_text("Hello."))))
    hass.config_entries.async_update_entry(linked, title=" " + "x" * 100)
    await _say(hass, "Hi")
    hass.config_entries.async_update_entry(linked, title="  ")
    await _say(hass, "Hi")

    long, blank = _sent(aioclient_mock)
    assert long["tank_name"] == "x" * 80
    assert "tank_name" not in blank


async def test_chat_runs_the_tools_claude_asks_for_then_answers(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(
        MESSAGES,
        side_effect=_replies(_said(_text("Let me look."), ASK_TANK, stop_reason="tool_use"), _said(_text("60 L."))),
    )

    result = await _say(hass, "How big is the tank?")

    assert result.response.speech["plain"]["speech"] == "60 L."
    first, second = _sent(aioclient_mock)
    assert {key: first[key] for key in ("tank_id", "tank_name", "feature", "model", "max_tokens")} == {
        "tank_id": linked.runtime_data.tank_id,
        "tank_name": "Nano",
        "feature": "chat",
        "model": MODEL_IDS[ClaudeSettings().chat_model],
        "max_tokens": MAX_TOKENS,
    }
    assert "TankKeeper" in first["system"]
    assert "tankkeeper__get_tank" in {tool["name"] for tool in first["tools"]}
    assert first["messages"] == [{"role": "user", "content": [_text("How big is the tank?")]}]
    assert second["messages"][1] == {"role": "assistant", "content": [_text("Let me look."), ASK_TANK]}
    [result_block] = second["messages"][2]["content"]
    assert result_block["tool_use_id"] == "toolu_1"
    assert "Nano" in result_block["content"]
    assert "is_error" not in result_block
    assert aioclient_mock.mock_calls[0][3] == {"Authorization": "Bearer tk_live_key"}


async def test_the_cloud_agent_speaks_every_language(hass: HomeAssistant, linked: MockConfigEntry) -> None:
    assert conversation.async_get_conversation_languages(hass, CLOUD_AGENT) == MATCH_ALL


async def test_an_empty_answer_is_left_out_of_the_next_turn(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    thought = {"type": "thinking", "thinking": "Hmm.", "signature": "sig"}
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(thought), _said(_text("Hello again."))))
    first = await _say(hass, "Hello")

    second = await _say(hass, "Are you there?", first.conversation_id)

    assert second.response.speech["plain"]["speech"] == "Hello again."
    assert _sent(aioclient_mock)[1]["messages"] == [
        {"role": "user", "content": [_text("Hello"), _text("Are you there?")]}
    ]


async def test_a_task_refuses_an_attachment_that_is_not_an_image(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker, tmp_path: Path
) -> None:
    (tmp_path / "notes.txt").write_text("Water change on Sunday")
    hass.config.media_dirs = {"local": str(tmp_path)}
    assert await async_setup_component(hass, "media_source", {})
    attachment = {"media_content_id": "media-source://media_source/local/notes.txt", "media_content_type": "text/plain"}

    with pytest.raises(HomeAssistantError, match="only send images to Claude, not text/plain"):
        await _task(hass, attachments=[attachment])

    assert _sent(aioclient_mock) == []


async def test_a_failed_tool_is_sent_back_as_an_error(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    missing = {"type": "tool_use", "id": "toolu_1", "name": "no_such_tool", "input": {}}
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(missing, stop_reason="tool_use"), _said(_text("Sorry."))))

    await _say(hass, "Hello")

    [result_block] = _sent(aioclient_mock)[1]["messages"][2]["content"]
    assert result_block["is_error"] is True


async def test_tankkeeper_chats_and_reviews_through_the_cloud_while_linked(
    linked: MockConfigEntry, call: Caller
) -> None:
    claude = await call.ok("get_claude")

    assert claude["chat_agent"] == CLOUD_AGENT
    assert claude["model_note"] == CLOUD_MODEL_NOTE
    assert linked.runtime_data.ai_task() == CLOUD_TASK


async def test_without_the_cloud_entities_there_is_no_agent_to_use(
    hass: HomeAssistant, linked: MockConfigEntry
) -> None:
    registry = er.async_get(hass)
    registry.async_remove(CLOUD_AGENT)
    registry.async_remove(CLOUD_TASK)

    assert linked.runtime_data.chat_agent() is None
    assert linked.runtime_data.ai_task() is None


async def test_a_new_link_rebinds_the_entities_to_the_new_key(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    hass.config_entries.async_update_entry(linked, data={**linked.data, CONF_CLOUD: {**LINK, "key": "tk_live_new"}})
    await hass.async_block_till_done()
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text("Hi."))))

    await _say(hass, "Hello")

    assert aioclient_mock.mock_calls[0][3] == {"Authorization": "Bearer tk_live_new"}


async def test_a_review_comment_comes_from_the_cloud(
    hass: HomeAssistant,
    linked: MockConfigEntry,
    call: Caller,
    aioclient_mock: AiohttpClientMocker,
    freezer: FrozenDateTimeFactory,
) -> None:
    await apply(call, await call.ok("set_claude", comments=True, reason="Reviews"))
    answer = '{"comment": "The cycle has started.", "test_review": "Ammonia is high as the cycle starts."}'
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text(answer))))

    await call.ok("record_test", values={"ammonia": 3})
    freezer.tick(DELAY_SECONDS)
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)

    [review] = list_of((await call.ok("get_reviews"))["reviews"])
    assert dict_of(review)["comment"] == "The cycle has started."
    [sent] = _sent(aioclient_mock)
    assert sent["feature"] == "review"
    assert sent["model"] == MODEL_IDS[ClaudeSettings().review_model]
    assert sent["output_config"]["format"]["schema"]["properties"].keys() == {"comment", "test_review"}
    [test] = list_of((await call.ok("get_log", kind="test"))["entries"])
    assert dict_of(test)["review"] == "Ammonia is high as the cycle starts."


async def test_a_photo_check_sends_the_photo_to_the_cloud(
    hass: HomeAssistant, linked: MockConfigEntry, call: Caller, aioclient_mock: AiohttpClientMocker
) -> None:
    await async_add_camera(hass)
    await apply(call, await call.ok("set_camera", camera=CAMERA, check_time="", reason="The tank camera"))
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text("{}"))))

    await call.ok("check_now")

    [sent] = _sent(aioclient_mock)
    assert sent["feature"] == "photo_check"
    [_, image] = sent["messages"][0]["content"]
    assert image["source"]["media_type"] == "image/jpeg"
    assert image["source"]["data"] == b64encode(PHOTO).decode()


async def test_a_task_without_a_structure_gets_claudes_text(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text("Done."))))

    result = await _task(hass)

    assert result.data == "Done."
    [sent] = _sent(aioclient_mock)
    assert sent["feature"] == "task"
    assert "output_config" not in sent
    assert "tools" not in sent


async def test_a_task_with_a_structure_gets_claudes_json(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text('{"name": "Nano"}'))))

    result = await _task(hass, structure=vol.Schema({vol.Required("name"): str}))

    assert result.data == {"name": "Nano"}
    [sent] = _sent(aioclient_mock)
    assert sent["output_config"]["format"]["schema"]["required"] == ["name"]


@pytest.mark.parametrize(
    ("reply", "message"),
    [
        ((402, {"error": "balance", "message": "Top up your balance"}), "Top up your balance"),
        ((502, {"error": "upstream"}), "TankKeeper Cloud answered 502"),
        ((200, {"credits": 0}), "TankKeeper Cloud answered without a message"),
        ((200, {"message": {"content": [{"type": "text"}]}}), "TankKeeper Cloud sent a reply without 'text'"),
        (_said(_text("Let me look."), ASK_TANK, stop_reason="max_tokens"), STOPPED["max_tokens"]),
        (_said(stop_reason="max_tokens"), STOPPED["max_tokens"]),
        (_said(_text("No."), stop_reason="refusal"), "Claude declined to answer"),
        (_said(ASK_TANK, stop_reason="tool_use"), "Claude called tools too many times without an answer"),
    ],
)
async def test_a_task_says_why_the_cloud_could_not_answer(
    hass: HomeAssistant,
    linked: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    reply: tuple[int, dict[str, Any]],
    message: str,
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(reply))

    with pytest.raises(HomeAssistantError) as err:
        await _task(hass, llm_api="tankkeeper")

    assert err.value.translation_key == "cloud_failed"
    assert err.value.translation_placeholders == {"message": message}


async def test_a_cut_off_answer_keeps_what_claude_wrote(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text("Dose 2 ml"), stop_reason="max_tokens")))

    result = await _say(hass, "How much?")

    assert result.response.speech["plain"]["speech"] == "Dose 2 ml" + CUT_SHORT


async def test_cut_off_json_fails_a_structured_task(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text('{"name": "Na'), stop_reason="max_tokens")))

    with pytest.raises(HomeAssistantError) as err:
        await _task(hass, structure=vol.Schema({vol.Required("name"): str}))

    assert err.value.translation_placeholders == {"message": STOPPED["max_tokens"]}


async def test_tools_stop_after_the_most_turns(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(ASK_TANK, stop_reason="tool_use")))

    with pytest.raises(HomeAssistantError):
        await _task(hass, llm_api="tankkeeper")

    assert len(_sent(aioclient_mock)) == MAX_TOOL_ITERATIONS


async def test_an_answer_that_is_not_json_fails_a_structured_task(
    hass: HomeAssistant, linked: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(MESSAGES, side_effect=_replies(_said(_text("Nano"))))

    with pytest.raises(HomeAssistantError) as err:
        await _task(hass, structure=vol.Schema({vol.Required("name"): str}))

    assert err.value.translation_placeholders == {"message": "Claude's answer is not JSON"}
