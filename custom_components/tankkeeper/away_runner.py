"""The evening message while away: whether each light went on and off today, the status and today's photo."""

from datetime import datetime, time
import logging

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.event import async_track_time_change
from homeassistant.util import dt as dt_util

from .away import away_message, light_line
from .const import DOMAIN, PANEL_URI
from .photos import PHOTO_PATH
from .rules import LEVEL_TITLES
from .service import TankkeeperService
from .status import NOTIFY_DOMAIN

_LOGGER = logging.getLogger(__name__)

MESSAGE_TIME = time(20, 5)
TAG = f"{DOMAIN}-away"


class AwayRunner:
    """Sends the evening message to the status-alert devices on each day away."""

    def __init__(self, hass: HomeAssistant, service: TankkeeperService) -> None:
        """Keep what the runner needs. Nothing runs until start."""
        self._hass = hass
        self._service = service

    @callback
    def start(self) -> CALLBACK_TYPE:
        """Run at MESSAGE_TIME every day. Returns a function that stops it."""
        return async_track_time_change(
            self._hass, self._async_evening, hour=MESSAGE_TIME.hour, minute=MESSAGE_TIME.minute, second=0
        )

    async def _async_evening(self, now: datetime) -> None:
        local = dt_util.as_local(now)
        period = self._service.away_on(local.date())
        if period is None:
            return
        start = dt_util.start_of_local_day(local)
        lines = [
            light_line(
                light.model,
                [
                    (dt_util.as_local(on), dt_util.as_local(off))
                    for on, off in await self._service.async_light_on_periods(light, start, now)
                ],
                local,
            )
            for light in self._service.active_lights()
        ]
        message = away_message(period, local.date(), lines, LEVEL_TITLES[self._service.status().level])
        data: dict[str, object] = {"tag": TAG, "url": PANEL_URI, "clickAction": PANEL_URI}
        photo = next(
            (
                check
                for check in reversed(self._service.photo_checks())
                if dt_util.as_local(check.time).date() == local.date() and self._service.photo_path(check) is not None
            ),
            None,
        )
        if photo is not None:
            data["image"] = f"{PHOTO_PATH}/{photo.id}"
        payload = {"title": f"{self._service.tank_name()}: away", "message": message, "data": data}
        for device in self._service.reminders().status_notify:
            try:
                await self._hass.services.async_call(NOTIFY_DOMAIN, device, payload, blocking=True)
            except HomeAssistantError as err:
                _LOGGER.warning("Could not send the away message to %s: %s", device, err)
