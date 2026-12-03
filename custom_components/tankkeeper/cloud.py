"""TankKeeper Cloud: link this Home Assistant with a device code, call Claude with its key, and revoke the key.

With the key, Home Assistant also reads and changes the account's daily credit limit and auto top-up.

The owner approves the code on tank-keeper.com. Home Assistant polls until then, and gets a key that pays for Claude
calls from the owner's credits. The key lives in the config entry, never in the store or the history.
"""

import asyncio
from dataclasses import dataclass
from datetime import date
from http import HTTPStatus
from typing import Any, NewType

from aiohttp import ClientError, ClientSession

from .claude import Model

CLOUD_URL = "https://tank-keeper.com/api/v1"
MODEL_IDS = {Model.HAIKU: "claude-haiku-5-5", Model.SONNET: "claude-sonnet-5-5", Model.OPUS: "claude-opus-5-5"}

InstallationId = NewType("InstallationId", str)
InstallationKey = NewType("InstallationKey", str)


class CloudError(Exception):
    """TankKeeper Cloud could not be reached, or gave an answer that can't be used."""


class LinkDeniedError(CloudError):
    """The owner turned the link down on tank-keeper.com."""


class LinkExpiredError(CloudError):
    """The code ran out before the owner approved it."""


@dataclass(frozen=True, slots=True, kw_only=True)
class DeviceCode:
    """A code the owner enters on tank-keeper.com, and the secret Home Assistant polls with."""

    device_code: str
    user_code: str
    verification_uri: str
    verification_uri_complete: str
    interval: int


@dataclass(frozen=True, slots=True, kw_only=True)
class Installation:
    """The link of one Home Assistant: the installation and the key its calls use."""

    installation_id: InstallationId
    key: InstallationKey


@dataclass(frozen=True, slots=True, kw_only=True)
class CloudLink:
    """The link as kept in the config entry, with the day it was made."""

    installation: Installation
    linked_on: date

    def to_json(self) -> dict[str, str]:
        """Serialise for the config entry."""
        return {
            "installation_id": self.installation.installation_id,
            "key": self.installation.key,
            "linked_on": self.linked_on.isoformat(),
        }

    @classmethod
    def from_json(cls, data: object) -> CloudLink | None:
        """Read from the config entry. None when there is no link."""
        if not isinstance(data, dict):
            return None
        return cls(
            installation=Installation(
                installation_id=InstallationId(data["installation_id"]), key=InstallationKey(data["key"])
            ),
            linked_on=date.fromisoformat(data["linked_on"]),
        )


async def async_start(session: ClientSession, name: str) -> DeviceCode:
    """Ask for a new code. The name shows on tank-keeper.com next to the code."""
    status, body = await _post(session, "device/code", {"name": name})
    if status != HTTPStatus.OK:
        raise CloudError(f"TankKeeper Cloud answered {status}")
    try:
        return DeviceCode(
            device_code=_str(body, "device_code"),
            user_code=_str(body, "user_code"),
            verification_uri=_str(body, "verification_uri"),
            verification_uri_complete=_str(body, "verification_uri_complete"),
            interval=_int(body, "interval"),
        )
    except (KeyError, TypeError) as err:
        raise CloudError(f"TankKeeper Cloud sent a code without {err}") from None


async def async_wait(session: ClientSession, code: DeviceCode) -> Installation:
    """Poll until the owner approves the code. Raises LinkDeniedError, LinkExpiredError or CloudError."""
    while True:
        status, body = await _post(session, "device/token", {"device_code": code.device_code})
        if status == HTTPStatus.OK:
            try:
                return Installation(
                    installation_id=InstallationId(_str(body, "installation_id")),
                    key=InstallationKey(_str(body, "installation_key")),
                )
            except (KeyError, TypeError) as err:
                raise CloudError(f"TankKeeper Cloud approved the link without {err}") from None
        match body.get("error"):
            case "authorization_pending":
                await asyncio.sleep(code.interval)
            case "access_denied":
                raise LinkDeniedError("You turned this link down")
            case "expired_token" | "invalid_grant":
                raise LinkExpiredError("The code ran out")
            case error:
                raise CloudError(f"TankKeeper Cloud answered {status} {error}")


async def async_revoke(session: ClientSession, key: InstallationKey) -> None:
    """Revoke the key. A key the cloud no longer knows counts as revoked."""
    try:
        async with session.delete(f"{CLOUD_URL}/installation", headers={"Authorization": f"Bearer {key}"}) as answer:
            status = answer.status
    except ClientError as err:
        raise CloudError(f"TankKeeper Cloud could not be reached: {err}") from None
    if status not in (HTTPStatus.OK, HTTPStatus.NO_CONTENT, HTTPStatus.UNAUTHORIZED):
        raise CloudError(f"TankKeeper Cloud answered {status}")


async def async_message(session: ClientSession, key: InstallationKey, body: dict[str, Any]) -> dict[str, Any]:
    """Send one Messages API request through the cloud. Claude's reply, or CloudError with the cloud's reason."""
    status, answer = await _post(session, "messages", body, headers={"Authorization": f"Bearer {key}"})
    if status != HTTPStatus.OK:
        reason = answer.get("message")
        raise CloudError(reason if isinstance(reason, str) and reason else f"TankKeeper Cloud answered {status}")
    message = answer.get("message")
    if not isinstance(message, dict):
        raise CloudError("TankKeeper Cloud answered without a message")
    return message


async def async_settings(session: ClientSession, key: InstallationKey) -> dict[str, Any]:
    """The account's credits, daily credit limit and auto top-up, with the choices the cloud offers."""
    return await _settings(session, "GET", key, None)


async def async_set_settings(session: ClientSession, key: InstallationKey, change: dict[str, Any]) -> dict[str, Any]:
    """Change the daily credit limit or auto top-up, and return the settings as saved.

    Auto top-up needs a card saved on tank-keeper.com: without one, CloudError says so and nothing changes.
    """
    return await _settings(session, "PUT", key, change)


async def _settings(
    session: ClientSession, method: str, key: InstallationKey, change: dict[str, Any] | None
) -> dict[str, Any]:
    status, body = await _request(session, method, "settings", change, headers={"Authorization": f"Bearer {key}"})
    if status != HTTPStatus.OK:
        reason = body.get("message")
        raise CloudError(reason if isinstance(reason, str) and reason else f"TankKeeper Cloud answered {status}")
    try:
        _int(body, "credits")
    except KeyError, TypeError:
        raise CloudError("TankKeeper Cloud sent settings without credits") from None
    return body


async def _post(
    session: ClientSession, path: str, data: dict[str, Any], headers: dict[str, str] | None = None
) -> tuple[int, dict[str, Any]]:
    return await _request(session, "POST", path, data, headers)


async def _request(
    session: ClientSession, method: str, path: str, data: dict[str, Any] | None, headers: dict[str, str] | None = None
) -> tuple[int, dict[str, Any]]:
    try:
        async with session.request(method, f"{CLOUD_URL}/{path}", json=data, headers=headers) as answer:
            body = await answer.json(content_type=None)
            return answer.status, body if isinstance(body, dict) else {}
    except (ClientError, ValueError) as err:
        raise CloudError(f"TankKeeper Cloud could not be reached: {err}") from None


def _str(body: dict[str, Any], key: str) -> str:
    value = body[key]
    if not isinstance(value, str) or not value:
        raise TypeError(key)
    return value


def _int(body: dict[str, Any], key: str) -> int:
    value = body[key]
    if not isinstance(value, int) or isinstance(value, bool):
        raise TypeError(key)
    return value
