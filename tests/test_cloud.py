"""The TankKeeper Cloud client: the device sign-in and the key's revocation, against a mocked tank-keeper.com."""

from collections.abc import Callable
from http import HTTPStatus
from typing import Any

from aiohttp import ClientError
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
import pytest
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker, AiohttpClientMockResponse
from yarl import URL

from custom_components.tankkeeper.claude import Model
from custom_components.tankkeeper.cloud import (
    CLOUD_URL,
    MODEL_IDS,
    CloudError,
    DeviceCode,
    Installation,
    InstallationId,
    InstallationKey,
    LinkDeniedError,
    LinkExpiredError,
    async_revoke,
    async_set_settings,
    async_settings,
    async_start,
    async_wait,
)

CODE = {
    "device_code": "device-secret",
    "user_code": "BCDF-GHJK",
    "verification_uri": "https://tank-keeper.com/link",
    "verification_uri_complete": "https://tank-keeper.com/link?code=BCDF-GHJK",
    "expires_in": 900,
    "interval": 0,
}
DEVICE_CODE = DeviceCode(
    device_code="device-secret",
    user_code="BCDF-GHJK",
    verification_uri="https://tank-keeper.com/link",
    verification_uri_complete="https://tank-keeper.com/link?code=BCDF-GHJK",
    interval=0,
)
LINKED = {"installation_id": "inst_1", "installation_key": "tk_live_key"}


def _answers(*answers: tuple[int, dict[str, Any]]) -> Callable[..., Any]:
    """A side effect that gives each answer in turn, then the last one again."""
    queue = list(answers)

    async def answer(method: str, url: URL, data: Any) -> AiohttpClientMockResponse:
        status, body = queue.pop(0) if len(queue) > 1 else queue[0]
        return AiohttpClientMockResponse(method, url, status=HTTPStatus(status), json=body)

    return answer


async def test_start_asks_for_a_code_named_after_the_tank(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(f"{CLOUD_URL}/device/code", json=CODE)

    code = await async_start(async_get_clientsession(hass), "Home Assistant (Office)")

    assert code == DEVICE_CODE
    [(_, _, sent, _)] = aioclient_mock.mock_calls
    assert sent == {"name": "Home Assistant (Office)"}


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (500, {"error": "server_error"}),
        (200, {"user_code": "BCDF-GHJK"}),
        (200, {**CODE, "interval": "5"}),
        (200, {**CODE, "user_code": ""}),
    ],
)
async def test_start_fails_on_an_answer_it_cannot_use(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, status: int, body: dict[str, Any]
) -> None:
    aioclient_mock.post(f"{CLOUD_URL}/device/code", status=status, json=body)

    with pytest.raises(CloudError):
        await async_start(async_get_clientsession(hass), "Home Assistant (Office)")


async def test_start_fails_when_the_cloud_cannot_be_reached(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(f"{CLOUD_URL}/device/code", exc=ClientError())

    with pytest.raises(CloudError):
        await async_start(async_get_clientsession(hass), "Home Assistant (Office)")


async def test_wait_polls_until_the_link_is_approved(hass: HomeAssistant, aioclient_mock: AiohttpClientMocker) -> None:
    pending = (400, {"error": "authorization_pending"})
    aioclient_mock.post(f"{CLOUD_URL}/device/token", side_effect=_answers(pending, pending, (200, LINKED)))

    installation = await async_wait(async_get_clientsession(hass), DEVICE_CODE)

    assert installation == Installation(installation_id=InstallationId("inst_1"), key=InstallationKey("tk_live_key"))
    assert [sent for _, _, sent, _ in aioclient_mock.mock_calls] == [{"device_code": "device-secret"}] * 3


@pytest.mark.parametrize(
    ("error", "raised"),
    [
        ("access_denied", LinkDeniedError),
        ("expired_token", LinkExpiredError),
        ("invalid_grant", LinkExpiredError),
        ("server_error", CloudError),
    ],
)
async def test_wait_stops_when_the_link_cannot_be_made(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, error: str, raised: type[CloudError]
) -> None:
    aioclient_mock.post(f"{CLOUD_URL}/device/token", status=400, json={"error": error})

    with pytest.raises(raised):
        await async_wait(async_get_clientsession(hass), DEVICE_CODE)


async def test_wait_fails_on_an_approval_without_a_key(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.post(f"{CLOUD_URL}/device/token", json={"installation_id": "inst_1"})

    with pytest.raises(CloudError):
        await async_wait(async_get_clientsession(hass), DEVICE_CODE)


@pytest.mark.parametrize("status", [204, 401])
async def test_revoke_deletes_the_installation_or_finds_it_gone(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, status: int
) -> None:
    aioclient_mock.delete(f"{CLOUD_URL}/installation", status=status)

    await async_revoke(async_get_clientsession(hass), InstallationKey("tk_live_key"))

    [(_, _, _, headers)] = aioclient_mock.mock_calls
    assert headers == {"Authorization": "Bearer tk_live_key"}


async def test_revoke_fails_when_the_cloud_cannot_revoke(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.delete(f"{CLOUD_URL}/installation", status=500)

    with pytest.raises(CloudError):
        await async_revoke(async_get_clientsession(hass), InstallationKey("tk_live_key"))


def test_every_model_has_a_cloud_model_id() -> None:
    assert MODEL_IDS == {
        Model.HAIKU: "claude-haiku-5-5",
        Model.SONNET: "claude-sonnet-5-5",
        Model.OPUS: "claude-opus-5-5",
    }


async def test_revoke_fails_when_the_cloud_cannot_be_reached(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.delete(f"{CLOUD_URL}/installation", exc=ClientError())

    with pytest.raises(CloudError):
        await async_revoke(async_get_clientsession(hass), InstallationKey("tk_live_key"))


SETTINGS = {
    "credits": 840,
    "spent_today": 160,
    "daily_cap": 1000,
    "has_card": True,
    "top_up": {"on": False, "below": 1000, "pack": 10, "declined_at": None},
    "choices": {"daily_cap": [500, 1000], "top_up_below": [500, 1000], "packs": [{"dollars": 10, "credits": 9180}]},
}


async def test_settings_are_read_with_the_key(hass: HomeAssistant, aioclient_mock: AiohttpClientMocker) -> None:
    aioclient_mock.get(f"{CLOUD_URL}/settings", json=SETTINGS)

    assert await async_settings(async_get_clientsession(hass), InstallationKey("tk_live_key")) == SETTINGS
    [(_, _, _, headers)] = aioclient_mock.mock_calls
    assert headers == {"Authorization": "Bearer tk_live_key"}


async def test_settings_change_and_come_back(hass: HomeAssistant, aioclient_mock: AiohttpClientMocker) -> None:
    changed = {**SETTINGS, "daily_cap": 500}
    aioclient_mock.put(f"{CLOUD_URL}/settings", json=changed)

    change = {"daily_cap": 500}
    assert await async_set_settings(async_get_clientsession(hass), InstallationKey("tk_live_key"), change) == changed
    [(method, _, sent, headers)] = aioclient_mock.mock_calls
    assert (method, sent, headers) == ("PUT", change, {"Authorization": "Bearer tk_live_key"})


@pytest.mark.parametrize(
    ("status", "body", "message"),
    [
        (
            409,
            {"error": "no_card", "message": "Save a card on tank-keeper.com first."},
            "Save a card on tank-keeper.com first.",
        ),
        (401, {"error": "unauthorized", "message": "Unknown or revoked key."}, "Unknown or revoked key."),
        (500, {}, "TankKeeper Cloud answered 500"),
        (200, {"credits": "840"}, "TankKeeper Cloud sent settings without credits"),
    ],
)
async def test_settings_fail_with_the_clouds_reason(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, status: int, body: dict[str, Any], message: str
) -> None:
    aioclient_mock.put(f"{CLOUD_URL}/settings", status=status, json=body)

    with pytest.raises(CloudError, match=message):
        await async_set_settings(async_get_clientsession(hass), InstallationKey("tk_live_key"), {"daily_cap": 500})


async def test_settings_fail_when_the_cloud_cannot_be_reached(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> None:
    aioclient_mock.get(f"{CLOUD_URL}/settings", exc=ClientError())

    with pytest.raises(CloudError):
        await async_settings(async_get_clientsession(hass), InstallationKey("tk_live_key"))
