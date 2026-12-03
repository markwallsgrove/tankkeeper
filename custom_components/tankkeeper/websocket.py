"""Websocket commands for the TankKeeper panel: every tool it can use, plus the actions only the owner takes.

A tool command takes the tool's arguments under args, as some are called id or type.
While the tank is linked to TankKeeper Cloud, the panel also reads and changes the daily credit limit and auto top-up.
"""

from collections.abc import Awaitable, Callable
from typing import Any, cast

from homeassistant.components.websocket_api import async_register_command
from homeassistant.components.websocket_api.connection import ActiveConnection
from homeassistant.components.websocket_api.const import WebSocketCommandHandler
from homeassistant.components.websocket_api.decorators import async_response, require_admin, websocket_command
from homeassistant.components.websocket_api.messages import BASE_COMMAND_MESSAGE_SCHEMA
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.util.json import JsonObjectType
import probatio as p

from .cloud import CloudError, InstallationKey, async_set_settings, async_settings
from .const import DOMAIN
from .domain import Record, Source, TankkeeperError
from .service import Actor, TankkeeperService
from .tools import NON_EMPTY, SPECS, Spec, photo_json, proposal_json

type Message = dict[str, Any]
type Command = Callable[[TankkeeperService, Message, Actor], Awaitable[JsonObjectType]]

CONVERSATION_ONLY = frozenset(
    {"save_conversation", "start_batch", "start_setup", "get_batch", "apply_change", "reject_change"}
)
PANEL_REASON = "Changed in the TankKeeper panel"
PANEL_ONLY = (
    "accept_proposal",
    "reject_proposal",
    "accept_finding",
    "reject_finding",
    "chat_agent",
    "cloud_settings",
    "set_cloud_settings",
)
PANEL_COMMANDS = frozenset(
    f"{DOMAIN}/{name}" for name in (*(spec.name for spec in SPECS if spec.name not in CONVERSATION_ONLY), *PANEL_ONLY)
)
NOT_LOADED = "not_loaded"


class NotLinkedError(TankkeeperError):
    """The tank is not linked to TankKeeper Cloud."""

    key = "not_linked"


class CloudRequestError(TankkeeperError):
    """TankKeeper Cloud could not be reached, or turned the request down."""

    key = "cloud"


@callback
def async_register(hass: HomeAssistant) -> None:
    """Register every panel command. Each finds the loaded tank when it runs."""
    for spec in SPECS:
        if spec.name not in CONVERSATION_ONLY:
            async_register_command(hass, f"{DOMAIN}/{spec.name}", _tool_command(spec), _schema(spec))
    async_register_command(hass, accept_proposal)
    async_register_command(hass, reject_proposal)
    async_register_command(hass, accept_finding)
    async_register_command(hass, reject_finding)
    async_register_command(hass, chat_agent)
    async_register_command(hass, cloud_settings)
    async_register_command(hass, set_cloud_settings)


def panel_args(spec: Spec) -> dict[p.Marker, object]:
    """The tool's own arguments, without a conversation, and with a reason the panel need not give."""
    fields: dict[p.Marker, object] = {
        key: value for key, value in spec.schema.items() if str(key) not in ("conversation_id", "reason")
    }
    if any(str(key) == "reason" for key in spec.schema):
        fields[p.Optional("reason", default=PANEL_REASON)] = NON_EMPTY
    return fields


def _schema(spec: Spec) -> p.Schema:
    return BASE_COMMAND_MESSAGE_SCHEMA.extend(
        {p.Required("type"): f"{DOMAIN}/{spec.name}", p.Optional("args", default=dict): panel_args(spec)}
    )


def _tool_command(spec: Spec) -> WebSocketCommandHandler:
    async def run(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
        return await spec.handler(service, cast(Record, msg["args"]), actor)

    return _command(run)


def _command(run: Command) -> WebSocketCommandHandler:
    """Run as the signed-in admin, with the panel as the source. Errors come back with their key."""

    @require_admin
    @async_response
    async def handle(hass: HomeAssistant, connection: ActiveConnection, msg: Message) -> None:
        entries = hass.config_entries.async_loaded_entries(DOMAIN)
        if not entries:
            connection.send_error(msg["id"], NOT_LOADED, "TankKeeper is not loaded")
            return
        service: TankkeeperService = entries[0].runtime_data
        actor = Actor(source=Source.PANEL, user_id=connection.user.id, conversation_id=None)
        try:
            result = await run(service, msg, actor)
        except TankkeeperError as err:
            connection.send_error(msg["id"], err.key, err.message)
            return
        connection.send_result(msg["id"], result)

    return handle


async def _chat_agent(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
    """The tank's Assist agent, which the panel's chat talks to, and the agent it passes chat to, if any."""
    hass = service.hass
    agent_id = er.async_get(hass).async_get_entity_id("conversation", DOMAIN, f"{service.entry_id}_agent")
    chat = service.chat_agent()
    return {
        "agent_id": agent_id,
        "ready": chat is not None,
        "chat_agent": None if chat is None else chat.id,
        "chat_agent_name": None if chat is None else chat.name,
    }


async def _cloud_settings(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
    """The account's credits, daily credit limit and auto top-up, with the choices the cloud offers."""
    key = _cloud_key(service)
    try:
        return cast(JsonObjectType, await async_settings(async_get_clientsession(service.hass), key))
    except CloudError as err:
        raise CloudRequestError(str(err)) from None


async def _set_cloud_settings(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
    """Change the daily credit limit or auto top-up on TankKeeper Cloud, and return the settings as saved."""
    key = _cloud_key(service)
    change: dict[str, Any] = {name: msg[name] for name in ("daily_cap", "top_up") if name in msg}
    try:
        return cast(JsonObjectType, await async_set_settings(async_get_clientsession(service.hass), key, change))
    except CloudError as err:
        raise CloudRequestError(str(err)) from None


def _cloud_key(service: TankkeeperService) -> InstallationKey:
    link = service.cloud_link()
    if link is None:
        raise NotLinkedError("This tank is not linked to TankKeeper Cloud")
    return link.installation.key


async def _accept(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
    await service.async_accept(msg["proposal_id"], actor.user_id, Source.PANEL)
    return proposal_json(service.state.proposal(msg["proposal_id"]))


async def _reject(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
    return proposal_json(await service.async_decline(msg["proposal_id"], actor.user_id))


async def _accept_finding(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
    return photo_json(service, await service.async_accept_finding(msg["check_id"], actor.user_id, Source.PANEL))


async def _reject_finding(service: TankkeeperService, msg: Message, actor: Actor) -> JsonObjectType:
    return photo_json(service, await service.async_reject_finding(msg["check_id"], actor.user_id))


accept_proposal = websocket_command(
    {p.Required("type"): f"{DOMAIN}/accept_proposal", p.Required("proposal_id"): NON_EMPTY}
)(_command(_accept))
reject_proposal = websocket_command(
    {p.Required("type"): f"{DOMAIN}/reject_proposal", p.Required("proposal_id"): NON_EMPTY}
)(_command(_reject))
accept_finding = websocket_command({p.Required("type"): f"{DOMAIN}/accept_finding", p.Required("check_id"): NON_EMPTY})(
    _command(_accept_finding)
)
chat_agent = websocket_command({p.Required("type"): f"{DOMAIN}/chat_agent"})(_command(_chat_agent))
reject_finding = websocket_command({p.Required("type"): f"{DOMAIN}/reject_finding", p.Required("check_id"): NON_EMPTY})(
    _command(_reject_finding)
)
cloud_settings = websocket_command({p.Required("type"): f"{DOMAIN}/cloud_settings"})(_command(_cloud_settings))
set_cloud_settings = websocket_command(
    {
        p.Required("type"): f"{DOMAIN}/set_cloud_settings",
        p.Optional("daily_cap"): int,
        p.Optional("top_up"): {p.Required("on"): bool, p.Required("below"): int, p.Required("pack"): int},
    }
)(_command(_set_cloud_settings))
