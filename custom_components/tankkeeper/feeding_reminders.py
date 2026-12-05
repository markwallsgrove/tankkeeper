"""Feeding reminders at each meal's time, with Fed, Food left and Skip actions."""

from datetime import date, datetime, time
import logging

from homeassistant.core import CALLBACK_TYPE, Event, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.event import async_track_time_change
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .domain import Source, TankkeeperError
from .feeding import OUTCOME_TITLES, DueMeal, feed_action, feed_id, parse_feed_action
from .reminders import ACTION_EVENT, NOTIFY_DOMAIN, track_time
from .rules import Level, Rule
from .service import Actor, TankkeeperService

_LOGGER = logging.getLogger(__name__)


def feed_tag(day: date, meal: int) -> str:
    """The notification tag for a meal."""
    return f"{DOMAIN}-{feed_id(day, meal)}"


class FeedingSender:
    """Sends a reminder at each meal's time and records the answer."""

    def __init__(self, hass: HomeAssistant, service: TankkeeperService) -> None:
        """Keep what the sender needs. Nothing runs until start."""
        self._hass = hass
        self._service = service
        self._times: tuple[time, ...] = ()
        self._timers: list[CALLBACK_TYPE] = []

    @callback
    def start(self) -> CALLBACK_TYPE:
        """Start the timers and listeners. Returns a function that stops them all."""
        self._reschedule()
        stop_records = self._service.async_add_listener(self._reschedule)
        stop_actions = self._hass.bus.async_listen(ACTION_EVENT, self._async_action)
        stop_midnight = async_track_time_change(self._hass, self._midnight, hour=0, minute=0, second=0)

        @callback
        def stop() -> None:
            stop_records()
            stop_actions()
            stop_midnight()
            self._cancel_timers()

        return stop

    @callback
    def _midnight(self, now: datetime) -> None:
        self._reschedule()

    @callback
    def _reschedule(self) -> None:
        """Set a timer for each of today's meal times, when they changed."""
        times = tuple(sorted({due.at for due in self._service.meals_on(dt_util.now().date())}))
        if times == self._times:
            return
        self._cancel_timers()
        self._times = times
        self._timers = [track_time(self._hass, at, self._async_meal_time) for at in times]

    @callback
    def _cancel_timers(self) -> None:
        for cancel in self._timers:
            cancel()
        self._timers.clear()

    async def _async_meal_time(self, now: datetime) -> None:
        local = dt_util.as_local(now)
        for due in self._service.meals_on(local.date()):
            if (due.at.hour, due.at.minute) == (local.hour, local.minute):
                await self._async_send(due)

    async def _async_send(self, due: DueMeal) -> None:
        less = next(
            (
                result
                for result in self._service.status().results
                if result.rule is Rule.FEEDING and result.level is not Level.ON_COURSE
            ),
            None,
        )
        message = f"Feed {due.meal.text()}." if less is None else f"Feed less than usual. {less.reason}"
        data: dict[str, object] = {
            "message": message,
            "title": f"{self._service.tank_name()}: feeding",
            "data": {
                "tag": feed_tag(due.day, due.index),
                "actions": [
                    {"action": feed_action(outcome, due.day, due.index), "title": title}
                    for outcome, title in OUTCOME_TITLES.items()
                ],
            },
        }
        for device in self._service.reminders().notify:
            try:
                await self._hass.services.async_call(NOTIFY_DOMAIN, device, data, blocking=True)
            except HomeAssistantError as err:
                _LOGGER.warning("Could not notify %s: %s", device, err)

    async def _async_action(self, event: Event) -> None:
        parsed = parse_feed_action(str(event.data.get("action") or ""))
        if parsed is None:
            return
        outcome, day, meal = parsed
        actor = Actor(source=Source.PANEL, user_id=event.context.user_id, conversation_id=None)
        try:
            await self._service.async_feed(day, meal, outcome, actor)
        except TankkeeperError as err:
            _LOGGER.warning("Could not record the meal: %s", err)
