"""Claude through TankKeeper Cloud, for the Cloud conversation agent and AI task entity.

Each turn sends the chat log as one Messages API request. When Claude asks for tools, Home Assistant runs them in the
chat log and sends the results back, until Claude answers without a tool.
"""

import base64
from collections.abc import Iterable
from dataclasses import dataclass, replace
from typing import Any

from homeassistant.components import conversation
from homeassistant.config_entries import ConfigEntry
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import llm
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.entity import Entity
from homeassistant.helpers.json import json_dumps
import probatio as p

from .claude import Model
from .cloud import MODEL_IDS, CloudError, CloudLink, async_message
from .const import DOMAIN
from .entity import tank_device
from .service import TankkeeperService

# Catches runaway replies: the prompt keeps answers short. TankKeeper Cloud holds credits for this many.
MAX_TOKENS = 16_000
MAX_TOOL_ITERATIONS = 20
# The longest tank name TankKeeper Cloud takes.
MAX_TANK_NAME = 80
# Added to a text answer that reached MAX_TOKENS, so the owner keeps what Claude wrote.
CUT_SHORT = "\n\n(Claude's answer was cut short.)"
# Why Claude stopped, when it stopped without an answer.
STOPPED = {
    "max_tokens": f"Claude's reply passed the limit of {MAX_TOKENS} tokens. Ask for a shorter answer",
    "model_context_window_exceeded": "The conversation is too long for Claude",
    "refusal": "Claude declined to answer",
    "pause_turn": "Claude paused before it answered",
}


class CloudLLMEntity(Entity):
    """Calls Claude through TankKeeper Cloud with the tank's installation key."""

    _attr_has_entity_name = True

    def __init__(self, entry: ConfigEntry[TankkeeperService], link: CloudLink, key: str) -> None:
        """Bind the entity to the tank and its link. A new link reloads the entry, so the link never goes stale."""
        self._link = link
        self._entry = entry
        self._service = entry.runtime_data
        self._attr_unique_id = f"{entry.entry_id}_{key}"
        self._attr_device_info = tank_device(entry.entry_id, entry.title)

    async def _async_answer(
        self, chat_log: conversation.ChatLog, feature: str, model: Model, structure: p.Schema | None = None
    ) -> conversation.AssistantContent:
        """Answer the chat log, running the tools Claude asks for. Claude's last answer."""
        system = chat_log.content[0]
        # The chat log always starts with the prompt Home Assistant built.
        assert isinstance(system, conversation.SystemContent)
        body: dict[str, Any] = {
            "tank_id": self._service.tank_id,
            "feature": feature,
            "model": MODEL_IDS[model],
            "max_tokens": MAX_TOKENS,
            "system": system.content,
        }
        # Read on each call: renaming the entry doesn't reload it. The site shows it in the owner's history.
        if tank_name := self._entry.title.strip()[:MAX_TANK_NAME]:
            body["tank_name"] = tank_name
        if chat_log.llm_api is not None and chat_log.llm_api.tools:
            body["tools"] = [_tool(tool, chat_log.llm_api.custom_serializer) for tool in chat_log.llm_api.tools]
        if structure is not None:
            serializer = chat_log.llm_api.custom_serializer if chat_log.llm_api else llm.selector_serializer
            schema = p.to_openapi(structure, custom_serializer=serializer, openapi_version="3.1.0")
            body["output_config"] = {"format": {"type": "json_schema", "schema": schema}}
        session = async_get_clientsession(self.hass)
        for _ in range(MAX_TOOL_ITERATIONS):
            messages = await self.hass.async_add_executor_job(_messages, chat_log.content)
            try:
                answer = await async_message(session, self._link.installation.key, {**body, "messages": messages})
                reply = _assistant_content(self.entity_id, answer)
            except CloudError as err:
                raise cloud_error(str(err)) from err
            # Cut-off JSON or a cut-off tool call is unusable, but cut-off text still answers.
            content = reply.content
            if reply.stop_reason == "max_tokens" and structure is None and content.content and not content.tool_calls:
                reply = _Reply(replace(content, content=content.content + CUT_SHORT), "end_turn")
            async for _result in chat_log.async_add_assistant_content(reply.content):
                pass
            if reply.stop_reason in STOPPED:
                raise cloud_error(STOPPED[reply.stop_reason])
            if not chat_log.unresponded_tool_results:
                return reply.content
        raise cloud_error("Claude called tools too many times without an answer")


@dataclass(frozen=True, slots=True)
class _Reply:
    content: conversation.AssistantContent
    stop_reason: object


def _assistant_content(agent_id: str, message: dict[str, Any]) -> _Reply:
    """Claude's reply as chat log content. CloudError when it is not a Messages API reply."""
    try:
        texts: list[str] = []
        calls: list[llm.ToolInput] = []
        for block in message["content"]:
            if block["type"] == "text":
                texts.append(str(block["text"]))
            elif block["type"] == "tool_use":
                calls.append(llm.ToolInput(id=block["id"], tool_name=block["name"], tool_args=dict(block["input"])))
    except (KeyError, TypeError, ValueError) as err:
        raise CloudError(f"TankKeeper Cloud sent a reply without {err}") from None
    content = conversation.AssistantContent(agent_id=agent_id, content="".join(texts) or None, tool_calls=calls or None)
    return _Reply(content, message.get("stop_reason"))


def _messages(content: Iterable[conversation.Content]) -> list[dict[str, Any]]:
    """The chat log as Messages API messages. Reads attachments, so it runs in the executor."""
    messages: list[dict[str, Any]] = []
    for item in content:
        if isinstance(item, conversation.UserContent):
            _add(messages, "user", [{"type": "text", "text": item.content}, *map(_image, item.attachments or [])])
        elif isinstance(item, conversation.AssistantContent):
            blocks: list[dict[str, Any]] = [{"type": "text", "text": item.content}] if item.content else []
            blocks.extend(
                {"type": "tool_use", "id": call.id, "name": call.tool_name, "input": call.tool_args}
                for call in item.tool_calls or []
            )
            _add(messages, "assistant", blocks)
        elif isinstance(item, conversation.ToolResultContent):
            result: dict[str, Any] = {
                "type": "tool_result",
                "tool_use_id": item.tool_call_id,
                "content": json_dumps(item.result.data),
            }
            if item.result.error:
                result["is_error"] = True
            _add(messages, "user", [result])
    return messages


def _add(messages: list[dict[str, Any]], role: str, blocks: list[dict[str, Any]]) -> None:
    """Add the blocks as a message, joined to the last one when it has the same role, as the API needs."""
    if not blocks:
        return
    if messages and messages[-1]["role"] == role:
        messages[-1]["content"].extend(blocks)
    else:
        messages.append({"role": role, "content": blocks})


def _image(attachment: conversation.Attachment) -> dict[str, Any]:
    mime_type = "image/jpeg" if attachment.mime_type == "image/jpg" else attachment.mime_type
    if not mime_type.startswith("image/"):
        raise cloud_error(f"TankKeeper Cloud can only send images to Claude, not {mime_type}")
    data = base64.b64encode(attachment.path.read_bytes()).decode()
    return {"type": "image", "source": {"type": "base64", "media_type": mime_type, "data": data}}


def _tool(tool: llm.Tool, serializer: Any) -> dict[str, Any]:
    schema = p.to_openapi(tool.parameters, custom_serializer=serializer, openapi_version="3.1.0")
    # The Messages API refuses these at the top of an input schema.
    schema = {key: value for key, value in schema.items() if key not in ("oneOf", "anyOf", "allOf")}
    return {"name": tool.name, "description": tool.description or "", "input_schema": schema}


def cloud_error(message: str) -> HomeAssistantError:
    """The error Home Assistant shows when TankKeeper Cloud cannot answer."""
    return HomeAssistantError(
        translation_domain=DOMAIN, translation_key="cloud_failed", translation_placeholders={"message": message}
    )
