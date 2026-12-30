"""Rolls late tasks forward to today, or marks them missed, at start and just after midnight."""

from datetime import datetime

from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.event import async_track_time_change

from .service import TankkeeperService


class PlanRunner:
    """Keeps the plan free of open tasks from past days."""

    def __init__(self, hass: HomeAssistant, service: TankkeeperService) -> None:
        """Keep what the runner needs. Nothing runs until start."""
        self._hass = hass
        self._service = service

    @callback
    def start(self) -> CALLBACK_TYPE:
        """Roll now, for days missed while Home Assistant was off, then every midnight. Returns the stop function."""
        self._hass.async_create_task(self._service.async_roll_forward(), eager_start=False)
        return async_track_time_change(self._hass, self._async_midnight, hour=0, minute=0, second=0)

    async def _async_midnight(self, now: datetime) -> None:
        await self._service.async_roll_forward()
