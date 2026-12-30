"""The one service layer that tools, flows and entities use to read and change records."""

from collections.abc import Awaitable, Callable, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from functools import partial
from pathlib import Path
import secrets
import shutil

from homeassistant.components.conversation import DOMAIN as CONVERSATION_DOMAIN, async_get_agent_info
from homeassistant.components.conversation.models import AgentInfo
from homeassistant.components.recorder import history
from homeassistant.const import STATE_ON, STATE_UNAVAILABLE
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.recorder import get_instance
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.ulid import ulid_now

from .autonomy import Ask, judge
from .away import (
    Away,
    away_on,
    check_overlap,
    is_conditioner,
    merge_changes,
    plan_away,
    replan,
    restore,
    task_changes,
    water_change_prep,
)
from .claude import AI_TASK_DOMAIN, CLAUDE_ID, ClaudeSettings, chat_agent, check_settings
from .cloud import CloudLink
from .const import CONF_CLOUD, DOMAIN, STORAGE_VERSION
from .domain import (
    CODE_ALPHABET,
    CODE_LENGTH,
    CODE_LIFETIME,
    DELETED_CONVERSATION,
    NO_DELETE,
    TANK_ID,
    CodeExpiredError,
    CodeWrongError,
    Collection,
    Conversation,
    DeleteRequest,
    FindingClosedError,
    HistoryEntry,
    InvalidInputError,
    Match,
    Message,
    NotFoundError,
    NothingToChangeError,
    Proposal,
    ProposalState,
    Record,
    RecordChangedError,
    Source,
    TankkeeperError,
    TankState,
    TooManyAttemptsError,
    accept_proposal,
    add_to_batch,
    apply_changes,
    apply_proposal,
    apply_reviewed,
    batch_view,
    changes_in_conversation,
    check_delete,
    delete_conversation,
    expire_proposal,
    find_batch,
    parse_tank_id,
    plan_changes,
    propose,
    record_turn,
    reject_proposal,
    rename_conversation,
    save_conversation,
    search_conversations,
    start_batch,
    tank_is_empty,
    undo_changes,
)
from .feeding import (
    FEEDING_ID,
    DueMeal,
    Feed,
    Feeding,
    Outcome,
    Signs,
    feed_entry,
    feed_id,
    feed_summary,
    meals_on,
    overfeeding,
    parse_feed,
)
from .filters import (
    Done,
    Filter,
    Flow,
    care_due_on,
    care_tasks,
    check_summary,
    parse_care_task_id,
    record_check,
)
from .lights import InvalidLightError, Light, LightEvent, LightStatus, dose_time, history_periods, on_periods, prune_log
from .photos import (
    CAMERA_ID,
    Area,
    CameraSettings,
    CheckReason,
    IssueState,
    PhotoCheck,
    asked_on,
    check_camera,
    kept_checks,
    photo_file,
    remove_unused,
    tile_files,
    without_old_photos,
)
from .plan import (
    FOLLOW_UP_DAYS,
    REMINDERS_ID,
    REPEAT_DAYS,
    PlanUpdate,
    Reminders,
    Scope,
    Series,
    Slot,
    Task,
    TaskEdit,
    TaskStatus,
    change_summary,
    dose_for,
    edit_series,
    followers_targets,
    parse_occurrence_id,
    plan_tasks,
    remove_from_series,
    remove_summary,
    roll_forward,
    roll_summary,
    series_shift_targets,
    slot_for,
    summary_for,
    task_log_targets,
)
from .reviews import Review, comments_on, kept
from .rules import RULES_ID, CheckIn, Facts, LightCheck, Reading, RuleSettings, Stage, Status, check_in, evaluate

CHANGED_SINCE = "The plan changed while Claude was reviewing it"
type Target = tuple[Collection, str, Record | None]
type PhotoChecker = Callable[[CheckReason, Area | None, str | None], Awaitable[PhotoCheck]]

_DRAFT: ContextVar[tuple[TankkeeperService, TankState] | None] = ContextVar("tankkeeper_draft", default=None)


@dataclass(frozen=True, slots=True, kw_only=True)
class Actor:
    """Who is asking, from where, and in which conversation."""

    source: Source
    user_id: str | None
    conversation_id: str | None


PLAN_ACTOR = Actor(source=Source.PLAN, user_id=None, conversation_id=None)


@dataclass(frozen=True, slots=True, kw_only=True)
class AwayEdit:
    """What adding, changing or removing an away period stores: the period, None once removed, and the tasks."""

    period: Away | None
    away_id: str
    changed: frozenset[str]
    taken_away: frozenset[str]
    tasks: Mapping[str, Record | None]

    @property
    def put_back(self) -> int:
        """How many tasks go back to how they were before the period."""
        return sum(1 for task_id in self.tasks if task_id not in self.changed and task_id not in self.taken_away)

    @property
    def removed(self) -> int:
        """How many tasks the period added are taken away."""
        return sum(1 for task_id in self.tasks if task_id not in self.changed and task_id in self.taken_away)

    @property
    def targets(self) -> list[Target]:
        """The records to store."""
        return [
            (Collection.AWAY, self.away_id, None if self.period is None else self.period.to_record()),
            *((Collection.TASKS, task_id, record) for task_id, record in self.tasks.items()),
        ]


def _added(period: Away, put_back: Mapping[str, Record | None]) -> frozenset[str]:
    """The prep and catch-up tasks of the period that putting back takes away."""
    return frozenset(change.task_id for change in period.changes if change.added and change.task_id in put_back)


def new_code() -> str:
    """A random confirm code."""
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))


class TankkeeperService:
    """Holds one tank's records and saves every change to Home Assistant storage."""

    def __init__(
        self,
        hass: HomeAssistant,
        entry_id: str,
        *,
        clock: Callable[[], datetime] = dt_util.utcnow,
        code_factory: Callable[[], str] = new_code,
    ) -> None:
        """Set up storage for the config entry."""
        self.hass = hass
        self.entry_id = entry_id
        self.tank_id = parse_tank_id(entry_id)
        self._store: Store[Record] = Store(hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}")
        self._clock = clock
        self._code_factory = code_factory
        self._listeners: list[CALLBACK_TYPE] = []
        self._light_status: dict[str, LightStatus] = {}
        self._state = TankState()
        self._photo_checker: PhotoChecker | None = None
        self._asking = 0
        self._deletes: dict[tuple[str, str | None], DeleteRequest] = {}
        self.photo_dir = Path(hass.config.path(DOMAIN, "photos"))

    @property
    def state(self) -> TankState:
        """The records to read. Inside drafting, they include the open batch's changes."""
        draft = _DRAFT.get()
        return draft[1] if draft is not None and draft[0] is self else self._state

    @contextmanager
    def drafting(self, actor: Actor) -> Iterator[None]:
        """Read the records as the person's open batch would leave them, so a change builds on the batch."""
        batch = find_batch(self._state, user_id=actor.user_id, conversation_id=actor.conversation_id)
        if batch is None or not batch.is_open(self._clock()):
            yield
            return
        token = _DRAFT.set((self, batch_view(self._state, batch)))
        try:
            yield
        finally:
            _DRAFT.reset(token)

    async def async_load(self, tank: Record) -> None:
        """Load the records, or start a new tank with the given details."""
        stored = await self._store.async_load()
        if stored is None:
            self._state = TankState()
            self._state.records[Collection.TANK][TANK_ID] = tank
            await self._async_save()
        else:
            self._state = TankState.from_json(stored)

    async def async_remove(self) -> None:
        """Delete the stored records and photos."""
        await self._store.async_remove()
        await self.hass.async_add_executor_job(shutil.rmtree, self.photo_dir, True)

    @callback
    def async_add_listener(self, listener: CALLBACK_TYPE) -> CALLBACK_TYPE:
        """Call the listener after every saved change. Returns a function that stops it."""
        self._listeners.append(listener)

        @callback
        def remove() -> None:
            self._listeners.remove(listener)

        return remove

    def records(self, collection: Collection) -> dict[str, Record]:
        """Every record in a collection, by id."""
        return dict(self.state.records[collection])

    def now(self) -> datetime:
        """The time now, from the service's clock."""
        return self._clock()

    def tank_name(self) -> str:
        """The tank's name."""
        return str(self.state.records[Collection.TANK].get(TANK_ID, {}).get("name") or DOMAIN.capitalize())

    def today(self) -> date:
        """The local date now."""
        return dt_util.as_local(self._clock()).date()

    def tasks(self, start: date | None = None, end: date | None = None) -> list[Task]:
        """Every stored task, the repeating tasks' occurrences from start to end, and filter care due up to end.

        Without a range, occurrences are made from FOLLOW_UP_DAYS ago to REPEAT_DAYS ahead.
        """
        today = self.today()
        first = today - timedelta(days=FOLLOW_UP_DAYS) if start is None else start
        last = today + timedelta(days=REPEAT_DAYS) if end is None else end
        return self._tasks_from(self.state.records[Collection.TASKS], first, last)

    def _tasks_from(self, stored: Mapping[str, Record], first: date, last: date) -> list[Task]:
        care = [
            task
            for task in care_tasks(self.active_filters(), last, cycling=self.cycling(), today=self.today())
            if task.id not in stored
        ]
        return [*plan_tasks(stored, self.state.records[Collection.SERIES], first, last), *care]

    def task(self, task_id: str) -> Task:
        """One task, stored, a repeating task's occurrence or filter care, or NotFoundError."""
        record = self.state.get(Collection.TASKS, task_id)
        if record is not None:
            return Task.from_record(task_id, record)
        care = parse_care_task_id(task_id)
        if care is not None:
            due = care_tasks(self.active_filters(), care[1], cycling=self.cycling(), today=self.today())
            if (task := next((task for task in due if task.id == task_id), None)) is not None:
                return task
        parsed = parse_occurrence_id(task_id)
        if parsed is not None:
            series_id, day = parsed
            series = self.state.get(Collection.SERIES, series_id)
            if series is not None and (found := Series.from_record(series_id, series)).occurs_on(day):
                return found.occurrence(day)
        raise NotFoundError(f"No {Collection.TASKS.value} record with id {task_id}")

    def series(self) -> list[Series]:
        """Every repeating task."""
        return [
            Series.from_record(series_id, record) for series_id, record in self.state.records[Collection.SERIES].items()
        ]

    def task_change(self, task_id: str, edit: TaskEdit, scope: Scope) -> tuple[list[Target], str]:
        """The records that change a task, or an occurrence and every later one, and the history summary.

        Raises NotFoundError, InvalidInputError for a change the scope can't make, or NothingToChangeError.
        """
        current = self.task(task_id)
        if scope is Scope.FUTURE:
            series, day = self._series_of(current)
            if edit.after is not None and self.state.get(Collection.SERIES, edit.after) is None:
                raise InvalidInputError(f"No repeating task {edit.after} to follow")
            update = edit_series(series, day, self.tasks(), edit, ulid_now())
            targets, summary = _plan_targets(update)
            followers = followers_targets(update, self.state.records[Collection.SERIES])
            return [*targets, *((Collection.SERIES, found.id, found.to_record()) for found in followers)], summary
        if edit.repeats:
            raise InvalidInputError("Change how a task repeats for this and future occurrences")
        changed = current.edit(
            now=self._clock(),
            text=edit.text,
            day=edit.day,
            slot=edit.slot,
            status=edit.status,
            note=edit.note,
            pinned=edit.pinned,
        )
        if changed == current:
            raise NothingToChangeError("The records already look like that")
        return [(Collection.TASKS, changed.id, changed.to_record())], change_summary(changed, current)

    def task_removal(self, task_id: str, scope: Scope) -> tuple[list[Target], str]:
        """The records that take a task, or an occurrence and every later one, out of the plan, and the summary."""
        current = self.task(task_id)
        if parse_care_task_id(current.id) is not None:
            raise InvalidInputError(
                "Filter care follows the filter's care intervals: skip the task, or change them with set_filter"
            )
        if scope is Scope.THIS and (
            current.series_id is None or self.state.get(Collection.SERIES, current.series_id) is None
        ):
            return [(Collection.TASKS, current.id, None)], remove_summary(current)
        series, day = self._series_of(current)
        return _plan_targets(remove_from_series(series, day, scope, self.tasks()))

    def _series_of(self, task: Task) -> tuple[Series, date]:
        """The repeating task an occurrence belongs to and the day it was planned for."""
        parsed = parse_occurrence_id(task.id)
        record = None if task.series_id is None else self.state.get(Collection.SERIES, task.series_id)
        if task.series_id is None or record is None or parsed is None:
            raise InvalidInputError(f"The task {task.text} does not repeat")
        return Series.from_record(task.series_id, record), parsed[1]

    def away_periods(self) -> list[Away]:
        """Every away period, earliest first."""
        periods = (Away.from_record(away_id, record) for away_id, record in self.state.records[Collection.AWAY].items())
        return sorted(periods, key=lambda period: period.start)

    def away_on(self, day: date) -> Away | None:
        """The away period that covers the day, or None when someone is home."""
        return away_on(self.away_periods(), day)

    def away_period(self, away_id: str) -> Away:
        """One away period, or NotFoundError."""
        return Away.from_record(away_id, self.state.require(Collection.AWAY, away_id))

    def away_targets(
        self, period: Away, *, prep: Sequence[str], catch_up: Sequence[str], replacing: Away | None = None
    ) -> AwayEdit:
        """What storing an away period and moving the plan out of it changes.

        When it replaces another period, what that one changed is put back first and the plan is made again from there.
        Raises InvalidInputError when it overlaps another period.
        """
        check_overlap(period, [other for other in self.away_periods() if replacing is None or other.id != replacing.id])
        today = self.today()
        stored = dict(self.state.records[Collection.TASKS])
        put_back, kept = (
            ({}, ()) if replacing is None else replan(replacing, period, stored, today, prep=prep, catch_up=catch_up)
        )
        for task_id, record in put_back.items():
            if record is None:
                stored.pop(task_id, None)
            else:
                stored[task_id] = record
        products = self.product_names()
        planned = self._tasks_from(stored, period.last_home, period.first_back)
        changed = plan_away(
            period,
            planned,
            prep=prep,
            catch_up=catch_up,
            slot_for=lambda text: slot_for(text, products),
            new_id=ulid_now,
            today=today,
        )
        earlier = () if replacing is None else [change for change in replacing.changes if change.task_id in put_back]
        recorded = replace(period, changes=merge_changes(kept, task_changes(changed, planned, stored), earlier))
        return AwayEdit(
            period=recorded,
            away_id=recorded.id,
            changed=frozenset(task.id for task in changed),
            taken_away=frozenset(() if replacing is None else _added(replacing, put_back)),
            tasks={**put_back, **{task.id: task.to_record() for task in changed}},
        )

    def away_removal(self, away_id: str) -> AwayEdit:
        """What taking an away period away and putting back the tasks it changed changes."""
        period = self.away_period(away_id)
        put_back = restore(period, self.state.records[Collection.TASKS], self.today())
        return AwayEdit(
            period=None, away_id=away_id, changed=frozenset(), taken_away=_added(period, put_back), tasks=put_back
        )

    def water_change_preps(self, day: date) -> list[tuple[Task, str]]:
        """The open water changes on a day, each with what to prepare: the litres and the conditioner dose."""
        tank = self.state.records[Collection.TANK].get(TANK_ID, {})
        volume = tank.get("dosing_volume_litres") or tank.get("volume_litres")
        conditioner = next(
            (
                product
                for product in self.state.records[Collection.PRODUCTS].values()
                if product.get("removed") is None and is_conditioner(product)
            ),
            None,
        )
        preps = []
        for task in self.tasks(day, day):
            message = water_change_prep(
                task.text, float(volume) if isinstance(volume, int | float) else None, conditioner
            )
            if task.day == day and task.status is TaskStatus.OPEN and message is not None:
                preps.append((task, message))
        return preps

    def reminders(self) -> Reminders:
        """The reminder settings."""
        return Reminders.from_json(self.state.get(Collection.SETTINGS, REMINDERS_ID))

    def reminders_on(self, day: date) -> Reminders:
        """The reminder settings for a day, with doses due when the first light turns on."""
        reminders = self.reminders()
        return replace(reminders, dose_time=dose_time(self.active_lights(), day, reminders.dose_time))

    def lights(self) -> list[Light]:
        """Every light, removed ones included."""
        return [
            Light.from_record(light_id, record) for light_id, record in self.state.records[Collection.LIGHTS].items()
        ]

    def active_lights(self) -> list[Light]:
        """The lights that have not been removed."""
        return [light for light in self.lights() if light.active]

    def has_lights(self) -> bool:
        """Whether a light is set."""
        return bool(self.active_lights())

    def light(self, light_id: str) -> Light:
        """One light that has not been removed, or NotFoundError."""
        light = Light.from_record(light_id, self.state.require(Collection.LIGHTS, light_id))
        if not light.active:
            raise NotFoundError(f"The light {light_id} was removed")
        return light

    def filters(self) -> list[Filter]:
        """Every filter, removed ones included."""
        return [
            Filter.from_record(filter_id, record)
            for filter_id, record in self.state.records[Collection.FILTERS].items()
        ]

    def active_filters(self) -> list[Filter]:
        """The filters that have not been removed."""
        return [filter_ for filter_ in self.filters() if filter_.active]

    def filter(self, filter_id: str) -> Filter:
        """One filter that has not been removed, or NotFoundError."""
        filter_ = Filter.from_record(filter_id, self.state.require(Collection.FILTERS, filter_id))
        if not filter_.active:
            raise NotFoundError(f"The filter {filter_id} was removed")
        return filter_

    def light_targets(self, light: Light) -> list[Target]:
        """The change that stores a light, after checking the integration can run it."""
        return [light_target(self.hass, light, self.active_lights())]

    def reason_for(self, entry: HistoryEntry) -> str | None:
        """The reason the proposal behind a history entry gave."""
        proposal = None if entry.proposal_id is None else self.state.proposals.get(entry.proposal_id)
        return None if proposal is None else proposal.reason

    def light_log(self) -> list[LightEvent]:
        """The on/off log of every light, oldest first."""
        return [LightEvent.from_json(event) for event in self.state.light_log]

    @callback
    def log_light(self, *events: LightEvent) -> None:
        """Add to the on/off log straight away, keeping only the last LOG_DAYS days, and save it."""
        log = prune_log([*self.light_log(), *events], self._clock())
        self._state.light_log = [event.to_json() for event in log]
        self.hass.async_create_task(self._async_save(), eager_start=False)

    async def async_light_on_periods(
        self, light: Light, since: datetime, until: datetime
    ) -> list[tuple[datetime, datetime]]:
        """When a light was on, from the day it was added.

        Uses the recorder's state history and the state now, and the on/off log for the time before the recorder's
        first state, or for all of it when the recorder has none or is not loaded.
        """
        start = max(since, dt_util.start_of_local_day(light.added))
        logged = on_periods(self.light_log(), light.id, start, until)
        if "recorder" not in self.hass.config.components:
            return logged
        states = await get_instance(self.hass).async_add_executor_job(
            partial(
                history.state_changes_during_period,
                self.hass,
                start,
                until,
                entity_id=light.entity_id,
                no_attributes=True,
            )
        )
        recorded = states.get(light.entity_id, [])
        now = self.hass.states.get(light.entity_id)
        if recorded and now is not None:
            recorded = [*recorded, now]
        changes = [(state.last_changed, state.state == STATE_ON) for state in recorded]
        return history_periods(changes, logged, start, until)

    def light_status(self, light_id: str) -> LightStatus:
        """Whether a light is following its schedule. Kept in memory only."""
        return self._light_status.get(light_id, LightStatus())

    @callback
    def set_light_status(self, light_id: str, status: LightStatus) -> None:
        """Change a light's status and tell the listeners."""
        if status == self.light_status(light_id):
            return
        if status.problem:
            self._light_status[light_id] = status
        else:
            self._light_status.pop(light_id, None)
        self.notify()

    @callback
    def notify(self) -> None:
        """Tell the listeners that something changed. They read the stored records, not a draft."""
        token = _DRAFT.set(None)
        try:
            for listener in list(self._listeners):
                listener()
        finally:
            _DRAFT.reset(token)

    def stage(self) -> Stage | None:
        """Whether the tank is cycling, from the tank details. None when it is not set."""
        stage = self.state.records[Collection.TANK].get(TANK_ID, {}).get("stage")
        return Stage(stage) if stage in list(Stage) else None

    def cycling(self) -> bool:
        """Whether the tank is cycling, when biological media is left alone."""
        return self.stage() is Stage.CYCLING

    def rule_settings(self) -> RuleSettings:
        """The limits of the rules."""
        return RuleSettings.from_json(self.state.get(Collection.SETTINGS, RULES_ID))

    def stage_targets(self, stage: Stage | None) -> list[Target]:
        """The change that stores whether the tank is cycling. None takes the stage away."""
        tank = {
            key: value for key, value in self.state.records[Collection.TANK].get(TANK_ID, {}).items() if key != "stage"
        }
        if stage is not None:
            tank["stage"] = stage.value
        return [(Collection.TANK, TANK_ID, tank)]

    def rule_targets(self, settings: RuleSettings) -> list[Target]:
        """The change that stores new rule limits, after checking them."""
        settings.check()
        if settings == self.rule_settings():
            raise NothingToChangeError("The rule limits already look like that")
        return [(Collection.SETTINGS, RULES_ID, settings.to_json())]

    def feeding(self) -> Feeding:
        """The feeding settings."""
        return Feeding.from_json(self.state.get(Collection.SETTINGS, FEEDING_ID))

    def feeding_targets(self, feeding: Feeding) -> list[Target]:
        """The change that stores new feeding settings, after checking them."""
        feeding.check()
        if feeding == self.feeding():
            raise NothingToChangeError("Feeding already looks like that")
        return [(Collection.SETTINGS, FEEDING_ID, feeding.to_json())]

    def meals_on(self, day: date) -> list[DueMeal]:
        """The meals due on a day, from the first light on to the last light off. None while away."""
        if self.away_on(day) is not None:
            return []
        schedules = [light.schedule_on(day) for light in self.active_lights()]
        window = (min(item.on for item in schedules), max(item.off for item in schedules)) if schedules else None
        return meals_on(self.feeding(), day, window)

    def feeds(self) -> list[Feed]:
        """Every meal recorded in the log, oldest first."""
        feeds = []
        for entry in self.state.records[Collection.LOG].values():
            moment = dt_util.parse_datetime(str(entry.get("time")))
            feed = None if moment is None else parse_feed(entry, moment)
            if feed is not None:
                feeds.append(feed)
        return sorted(feeds, key=lambda feed: feed.time)

    def feeding_signs(self) -> Signs:
        """The signs of too much food now, from the tank's nitrate tests and the meals with food left."""
        nitrate = [
            (dt_util.as_local(reading.time).date(), reading.values["nitrate"])
            for reading in self.readings()
            if reading.source == "tank" and "nitrate" in reading.values
        ]
        return overfeeding(self.feeding(), nitrate, self.feeds(), self.today())

    def readings(self) -> list[Reading]:
        """Every water test in the log."""
        readings = []
        for entry in self.state.records[Collection.LOG].values():
            values = entry.get("values")
            moment = dt_util.parse_datetime(str(entry.get("time")))
            if entry.get("kind") != "test" or not isinstance(values, dict) or moment is None:
                continue
            numbers = {
                name: float(value)
                for name, value in values.items()
                if isinstance(value, int | float) and not isinstance(value, bool)
            }
            readings.append(Reading(time=moment, source=str(entry.get("source")), values=numbers))
        return readings

    def status(self) -> Status:
        """The rules' result for the records now."""
        return evaluate(self._facts(), self.rule_settings())

    def check_in(self) -> CheckIn | None:
        """What the newest water test changed in the status. None when the tank has no test."""
        return check_in(self._facts(), self.rule_settings())

    def _facts(self) -> Facts:
        """What the rules look at now."""
        return Facts(
            now=self._clock(),
            tz=dt_util.get_default_time_zone(),
            stage=self.stage(),
            readings=tuple(self.readings()),
            tasks=tuple(self.tasks()),
            series=tuple(self.series()),
            lights=tuple(
                LightCheck(
                    name=light.model,
                    entity_id=light.entity_id,
                    automation=None if light.helpers is None else light.helpers.automation,
                    status=self.light_status(light.id),
                )
                for light in self.active_lights()
            ),
            filters=tuple(self.active_filters()),
            feeding=self.feeding(),
            feeds=tuple(self.feeds()),
            away=tuple(self.away_periods()),
        )

    def dosed_products(self) -> dict[str, str]:
        """The products still in use, by id and name, which dose tasks name."""
        return _dosed_products(self.state)

    def product_names(self) -> list[str]:
        """The name of every product, to tell doses from other tasks."""
        return [
            str(product["name"]) for product in self.state.records[Collection.PRODUCTS].values() if product.get("name")
        ]

    def reminder_targets(self, reminders: Reminders) -> list[Target]:
        """The change that stores new reminder settings, or NothingToChangeError when they are the same."""
        if reminders == self.reminders():
            raise NothingToChangeError("The reminders already look like that")
        return [(Collection.SETTINGS, REMINDERS_ID, reminders.to_json())]

    def claude(self) -> ClaudeSettings:
        """The Claude settings."""
        return ClaudeSettings.from_json(self.state.get(Collection.SETTINGS, CLAUDE_ID))

    def cloud_link(self) -> CloudLink | None:
        """The link to TankKeeper Cloud, or None when Claude runs through the Anthropic integration."""
        entry = self.hass.config_entries.async_get_known_entry(self.entry_id)
        return CloudLink.from_json(entry.data.get(CONF_CLOUD))

    def chat_agent(self) -> AgentInfo | None:
        """The conversation agent TankKeeper's Assist agent passes chat to, or None when there is none to use.

        While TankKeeper Cloud is linked, it is the Cloud agent.
        """
        if self.cloud_link() is None:
            return chat_agent(self.hass, self.claude())
        agent_id = self._cloud_entity(CONVERSATION_DOMAIN, "cloud_agent")
        return None if agent_id is None else async_get_agent_info(self.hass, agent_id)

    def ai_task(self) -> str | None:
        """The AI task entity for review comments and photo checks. While TankKeeper Cloud is linked, the Cloud one."""
        if self.cloud_link() is None:
            return self.claude().ai_task
        return self._cloud_entity(AI_TASK_DOMAIN, "cloud_task")

    def _cloud_entity(self, domain: str, key: str) -> str | None:
        return er.async_get(self.hass).async_get_entity_id(domain, DOMAIN, f"{self.entry_id}_{key}")

    def claude_targets(self, settings: ClaudeSettings) -> list[Target]:
        """The change that stores new Claude settings. Raises InvalidInputError or NothingToChangeError."""
        check_settings(self.hass, settings)
        if settings == self.claude():
            raise NothingToChangeError("The Claude settings already look like that")
        return [(Collection.SETTINGS, CLAUDE_ID, settings.to_json())]

    async def async_finish_task(self, task_id: str, status: TaskStatus, note: str | None, actor: Actor) -> HistoryEntry:
        """Complete or skip a task straight away. Completing filter care records it, as a check without the flow."""
        task = self.task(task_id)
        finished, target = self._finish_target(task, status, note)
        care = parse_care_task_id(task.id)
        filter_ = None if care is None else next((f for f in self.active_filters() if f.id == care[0]), None)
        if care is not None and filter_ is not None and status is TaskStatus.COMPLETE:
            due = care_due_on(filter_, care[1], cycling=self.cycling())
            if due:
                done = [Done(care=item.care, media_id=item.media_id, fitting_id=item.fitting_id) for item in due]
                now = self._clock()
                return await self.async_record_filter_check(
                    filter_.id,
                    moment=now.isoformat(),
                    day=dt_util.as_local(now).date(),
                    done=done,
                    flow=None,
                    notes=note,
                    actor=actor,
                    task=task,
                )
        return await self.async_set([target], actor, summary_for(finished))

    async def async_record_filter_check(
        self,
        filter_id: str,
        *,
        moment: str,
        day: date,
        done: Sequence[Done],
        flow: Flow | None,
        notes: str | None,
        actor: Actor,
        task: Task | None = None,
    ) -> HistoryEntry:
        """Record a filter check straight away, as one change that undoes together.

        The care done moves its dates, the log gets an entry, and each open care task the check settles completes.
        The task the check was recorded for completes too, even when it was due later.
        """
        current = self.filter(filter_id)
        if not done and flow is None:
            raise InvalidInputError("A check needs care done or the flow")
        checked = record_check(current, day, done, flow)
        summary = check_summary(current, done, flow)
        entry: Record = {
            "kind": "filter",
            "time": moment,
            "filter_id": current.id,
            "filter": current.name,
            "done": [item.to_json() for item in done],
            "flow": None if flow is None else flow.value,
            "summary": summary,
            "notes": notes,
        }
        targets: list[Target] = [
            (Collection.LOG, ulid_now(), entry),
            (Collection.FILTERS, current.id, checked.to_record()),
        ]
        left = {due.id for due in care_tasks([checked], day, cycling=self.cycling())}
        settled = [self.task(due.id) for due in care_tasks([current], day, cycling=self.cycling())]
        if task is not None and task.id not in {due.id for due in settled}:
            settled.append(task)
        for due in settled:
            if due.id not in left and due.status is TaskStatus.OPEN:
                finished, target = self._finish_target(due, TaskStatus.COMPLETE, None)
                targets.append(target)
                summary = f"{summary}; {summary_for(finished)}"
        return await self.async_set(targets, actor, summary)

    def _finish_target(self, task: Task, status: TaskStatus, note: str | None) -> tuple[Task, Target]:
        """The task finished now, and the change that stores it. Raises TaskNotOpenError."""
        finished = task.finish(status, note, self._clock())
        return finished, (Collection.TASKS, task.id, finished.to_record())

    def tank_is_empty(self) -> bool:
        """Whether the tank has nothing that setup fills in yet."""
        return tank_is_empty(self._state)

    def batch(self, actor: Actor) -> Proposal:
        """The person's pending batch in the conversation, or NotFoundError."""
        batch = find_batch(self._state, user_id=actor.user_id, conversation_id=actor.conversation_id)
        if batch is None:
            raise NotFoundError("No batch is waiting in this conversation. Call tankkeeper__start_batch")
        return batch

    def batch_records(self, batch: Proposal) -> TankState:
        """The records as the batch would leave them."""
        return batch_view(self._state, batch)

    def pending_proposals(self) -> list[Proposal]:
        """Proposals waiting for a yes, oldest first."""
        return [proposal for proposal in self.state.proposals.values() if proposal.state is ProposalState.PENDING]

    def history(self, collection: Collection | None, record_id: str | None, limit: int) -> list[HistoryEntry]:
        """The newest history entries, optionally only those touching one collection or record."""
        entries = [
            entry
            for entry in self.state.history
            if any(
                (collection is None or change.collection is collection)
                and (record_id is None or change.record_id == record_id)
                for change in entry.changes
            )
        ]
        return list(reversed(entries))[:limit]

    def conversation(self, conversation_id: str) -> tuple[Conversation, list[HistoryEntry]]:
        """A conversation and the changes made in it."""
        return self.state.conversation(conversation_id), changes_in_conversation(self.state, conversation_id)

    def conversations(self, limit: int) -> list[Conversation]:
        """The newest conversations."""
        ordered = sorted(self.state.conversations.values(), key=lambda item: item.updated, reverse=True)
        return ordered[:limit]

    def search_conversations(self, query: str, limit: int) -> list[tuple[Conversation, Match]]:
        """Conversations that hold the query, newest first, each with where it matches."""
        found = search_conversations(self.state, query)[:limit]
        return [(conversation, match) for conversation in found if (match := conversation.match(query)) is not None]

    def conversation_name(self, conversation_id: str | None) -> str | None:
        """The name of the conversation a change was made in, DELETED_CONVERSATION when it is gone."""
        if conversation_id is None:
            return None
        conversation = self.state.conversations.get(conversation_id)
        return DELETED_CONVERSATION if conversation is None else conversation.name()

    async def async_record(self, collection: Collection, record: Record, actor: Actor, summary: str) -> HistoryEntry:
        """Add a record straight away, as for doses, tests, contents and notes."""
        return await self.async_set(((collection, ulid_now(), record),), actor, summary)

    async def async_record_test(self, record: Record, task_id: str, actor: Actor, summary: str) -> HistoryEntry:
        """Add a test and complete the test task it was for, as one change that undoes together.

        The results are always kept: a tap test, or a task that is gone, done or not a test, completes nothing.
        """
        task = self._open_task(task_id) if record["source"] == "tank" else None
        return await self._record_completing(
            record, task if task is not None and task.is_test else None, actor, summary
        )

    def newest_test(self, test_ids: Iterable[str]) -> tuple[str, Record] | None:
        """The newest of these tests still in the log and its id, or None when none is."""
        log = self.records(Collection.LOG)
        timed = [
            (moment, test_id)
            for test_id in test_ids
            if test_id in log and (moment := dt_util.parse_datetime(str(log[test_id].get("time")))) is not None
        ]
        newest = max(timed, default=None)
        return None if newest is None else (newest[1], log[newest[1]])

    def test_review(self, test_id: str) -> str | None:
        """Claude's write-up of the test, or None when there is none."""
        return self._state.test_reviews.get(test_id)

    async def async_review_test(self, test_id: str, values: object, review: str) -> bool:
        """Keep Claude's write-up of a test. A test removed since, or with changed values, gets none.

        Write-ups of tests no longer in the log are dropped.
        """
        log = self.records(Collection.LOG)
        test = log.get(test_id)
        if test is None or test.get("values") != values:
            return False
        kept = {kept_id: text for kept_id, text in self._state.test_reviews.items() if kept_id in log}
        self._state.test_reviews = {**kept, test_id: review}
        await self._async_save()
        return True

    async def async_record_dose(self, record: Record, task_id: str, actor: Actor, summary: str) -> HistoryEntry:
        """Add a dose and complete the dose task it was for, as one change that undoes together.

        A dose task is one in the dose slot or whose text names a dose. The dose is always kept: a task that is gone,
        done or not a dose completes nothing.
        """
        task = self._open_task(task_id)
        is_dose = task is not None and (
            task.slot is Slot.DOSE or dose_for(task.text, self.dosed_products()) is not None
        )
        return await self._record_completing(record, task if is_dose else None, actor, summary)

    async def _record_completing(self, record: Record, task: Task | None, actor: Actor, summary: str) -> HistoryEntry:
        """Add a log record and complete the task, if any, in the same change."""
        targets: list[Target] = [(Collection.LOG, ulid_now(), record)]
        if task is not None:
            finished, target = self._finish_target(task, TaskStatus.COMPLETE, None)
            targets.append(target)
            summary = f"{summary}; {summary_for(finished)}"
        return await self.async_set(targets, actor, summary)

    def _open_task(self, task_id: str) -> Task | None:
        """The open task, if the id still names one."""
        try:
            task = self.task(task_id)
        except NotFoundError:
            return None
        return task if task.status is TaskStatus.OPEN else None

    async def async_feed(
        self, day: date, meal: int, outcome: Outcome, actor: Actor, note: str | None = None
    ) -> HistoryEntry:
        """Record what happened at a meal. Recording the same meal again replaces it."""
        due = next((item for item in self.meals_on(day) if item.index == meal), None)
        if due is None:
            raise NotFoundError(f"No meal {meal} is due on {day.isoformat()}")
        entry = feed_entry(due, outcome, self._clock(), note)
        return await self.async_set(((Collection.LOG, feed_id(day, meal), entry),), actor, feed_summary(due, outcome))

    async def async_set(self, targets: Iterable[Target], actor: Actor, summary: str) -> HistoryEntry:
        """Set records straight away, keeping the old versions in the history. A completed task goes in the log."""
        self._check_conversation(actor)
        entry = apply_changes(
            self._state,
            plan_changes(self._state, self._derived_targets(targets, self._state, _dosed_products(self._state))),
            history_id=ulid_now(),
            now=self._clock(),
            source=actor.source,
            conversation_id=actor.conversation_id,
            summary=summary,
            user_id=actor.user_id,
        )
        await self._async_save()
        return entry

    def _derived_targets(
        self, targets: Iterable[Target], state: TankState, products: Mapping[str, str]
    ) -> list[Target]:
        """The targets with what they imply: the log records of completed tasks, and repeating tasks moved on."""
        moved = series_shift_targets(
            targets, state.get, state.records[Collection.SERIES], self.today(), dt_util.get_default_time_zone()
        )
        return task_log_targets(moved, state.get, products)

    async def async_roll_forward(self) -> HistoryEntry | None:
        """Move each open task from before today to today, or mark it missed or tested, as roll_forward says.

        Nothing moves on a day away: the away plan already placed those tasks. Filter care is left out: it is not
        stored, and late care already shows on today until it is recorded. None when nothing changed.
        """
        today = self.today()
        if self.away_on(today) is not None:
            return None
        series = {
            series_id: Series.from_record(series_id, record)
            for series_id, record in self.state.records[Collection.SERIES].items()
        }
        tasks = [task for task in self.tasks() if parse_care_task_id(task.id) is None]
        tested = [dt_util.as_local(reading.time) for reading in self.readings() if reading.source == "tank"]
        changed = roll_forward(tasks, series, today, self._clock(), tested)
        if not changed:
            return None
        targets = [(Collection.TASKS, task.id, task.to_record()) for task in changed]
        return await self.async_set(targets, PLAN_ACTOR, roll_summary(changed))

    async def async_change(
        self,
        targets: Iterable[Target],
        actor: Actor,
        *,
        tool: str,
        summary: str,
        reason: str,
        evidence: str | None,
    ) -> Proposal | HistoryEntry:
        """Apply a change from the panel straight away, as the options flow does. Anyone else gets a proposal."""
        if actor.source is Source.PANEL:
            return await self.async_set(targets, actor, summary)
        return await self.async_propose(targets, actor, tool=tool, summary=summary, reason=reason, evidence=evidence)

    async def async_propose(
        self,
        targets: Iterable[Target],
        actor: Actor,
        *,
        tool: str,
        summary: str,
        reason: str,
        evidence: str | None,
    ) -> Proposal:
        """Store a proposal for the targets, or add them to the person's batch. Nothing changes until it is applied."""
        self._check_conversation(actor)
        batch = find_batch(self._state, user_id=actor.user_id, conversation_id=actor.conversation_id)
        if batch is not None:
            added = add_to_batch(
                self._state,
                batch.id,
                self._derived_targets(targets, (view := batch_view(self._state, batch)), _dosed_products(view)),
                now=self._clock(),
                tool=tool,
                summary=summary,
                reason=reason,
                evidence=evidence,
            )
            await self._async_save()
            return added
        proposal = propose(
            self._state,
            plan_changes(self._state, self._derived_targets(targets, self._state, _dosed_products(self._state))),
            proposal_id=ulid_now(),
            code=self._code_factory(),
            now=self._clock(),
            source=actor.source,
            user_id=actor.user_id,
            conversation_id=actor.conversation_id,
            tool=tool,
            summary=summary,
            reason=reason,
            evidence=evidence,
        )
        await self._async_save()
        return proposal

    async def async_undo(self, history_id: str, actor: Actor, reason: str) -> Proposal | HistoryEntry:
        """Put back what a history entry changed: straight away from the panel, otherwise as a proposal."""
        entry = self._state.history_entry(history_id)
        targets = [(change.collection, change.record_id, change.after) for change in undo_changes(entry)]
        return await self.async_change(
            targets, actor, tool="undo_change", summary=f"Undo: {entry.summary}", reason=reason, evidence=None
        )

    async def async_apply(self, proposal_id: str, code: str, actor: Actor) -> HistoryEntry:
        """Apply a proposal with its confirm code. A wrong code is saved as a failed attempt."""
        try:
            entry = apply_proposal(
                self._state,
                proposal_id,
                code,
                history_id=ulid_now(),
                now=self._clock(),
                source=actor.source,
                user_id=actor.user_id,
                conversation_id=actor.conversation_id,
            )
        finally:
            await self._async_save()
        return entry

    async def async_start_batch(self, actor: Actor, *, summary: str, reason: str, setup: bool) -> Proposal:
        """Open a batch for the person in the conversation, or return the open one."""
        self._check_conversation(actor)
        batch = start_batch(
            self._state,
            proposal_id=ulid_now(),
            code=self._code_factory(),
            now=self._clock(),
            source=actor.source,
            user_id=actor.user_id,
            conversation_id=actor.conversation_id,
            summary=summary,
            reason=reason,
            setup=setup,
        )
        await self._async_save()
        return batch

    async def async_accept(self, proposal_id: str, user_id: str | None, source: Source) -> HistoryEntry:
        """Apply a proposal from its notification or the panel, recording who accepted it."""
        entry = accept_proposal(
            self._state, proposal_id, history_id=ulid_now(), now=self._clock(), source=source, user_id=user_id
        )
        await self._async_save()
        return entry

    async def async_decline(self, proposal_id: str, user_id: str | None) -> Proposal:
        """Reject a proposal from its notification or the panel, recording who rejected it."""
        proposal = reject_proposal(self._state, proposal_id, now=self._clock(), user_id=user_id, any_user=True)
        await self._async_save()
        return proposal

    def applied_today(self) -> int:
        """How many review changes applied themselves today, for the daily limit."""
        today = self.today()
        return sum(
            1
            for entry in self._state.history
            if entry.source is Source.REVIEW and dt_util.as_local(entry.time).date() == today
        )

    async def async_apply_reviewed(self, proposal_ids: Iterable[str]) -> list[Proposal]:
        """Apply each of a review's proposals the tiers allow, in order. Each other one keeps why it waits.

        Returns the proposals that applied.
        """
        waiting = [
            proposal
            for proposal in map(self._state.proposal, proposal_ids)
            if proposal.state is ProposalState.PENDING and proposal.changes
        ]
        if not waiting:
            return []
        applied: list[Proposal] = []
        applied_today = self.applied_today()
        for proposal in waiting:
            proposal_id = proposal.id
            verdict = judge(
                self._state.records, proposal.changes, today=self.today(), applied_today=applied_today + len(applied)
            )
            if isinstance(verdict, Ask):
                self._state.proposals[proposal_id] = replace(proposal, ask_reason=verdict.reason)
                continue
            try:
                apply_reviewed(self._state, proposal_id, history_id=ulid_now(), now=self._clock())
            except RecordChangedError:
                self._state.proposals[proposal_id] = replace(proposal, ask_reason=CHANGED_SINCE)
                continue
            applied.append(self._state.proposal(proposal_id))
        await self._async_save()
        return applied

    async def async_undo_review(self, review: Review, user_id: str) -> list[HistoryEntry]:
        """Put back every change a review applied itself, newest first. One changed since is left as it is.

        Returns the history entries of the undos.
        """
        undone: list[HistoryEntry] = []
        applied = [self._state.proposal(proposal_id) for proposal_id in reversed(review.applied_ids)]
        for entry in [self._state.history_entry(proposal.history_id) for proposal in applied if proposal.history_id]:
            try:
                undone.append(
                    apply_changes(
                        self._state,
                        undo_changes(entry),
                        history_id=ulid_now(),
                        now=self._clock(),
                        source=Source.NOTIFICATION,
                        conversation_id=None,
                        summary=f"Undo: {entry.summary}",
                        user_id=user_id,
                    )
                )
            except RecordChangedError:
                continue
        await self._async_save()
        return undone

    async def async_expire(self, proposal_ids: Iterable[str]) -> None:
        """Close the proposals nobody answered in time."""
        for proposal_id in proposal_ids:
            if self._state.proposal(proposal_id).state is ProposalState.PENDING:
                expire_proposal(self._state, proposal_id, now=self._clock())
        await self._async_save()

    async def async_mark_notified(self, proposal_ids: Iterable[str]) -> None:
        """Remember that the proposals were sent, so they are sent once."""
        for proposal_id in proposal_ids:
            self._state.proposals[proposal_id] = replace(self._state.proposal(proposal_id), notified=True)
        await self._async_save()

    async def async_reject(self, proposal_id: str, actor: Actor) -> Proposal:
        """Close a proposal without applying it."""
        proposal = reject_proposal(self._state, proposal_id, now=self._clock(), user_id=actor.user_id)
        await self._async_save()
        return proposal

    async def async_save_conversation(
        self,
        conversation_id: str | None,
        actor: Actor,
        *,
        title: str | None,
        summary: str | None,
        messages: Iterable[Message],
    ) -> Conversation:
        """Start a conversation, or add to one."""
        if conversation_id is not None and conversation_id not in self._state.conversations:
            raise NotFoundError(f"No conversation with id {conversation_id}")
        conversation = save_conversation(
            self._state,
            conversation_id=conversation_id or ulid_now(),
            now=self._clock(),
            source=actor.source,
            user_id=actor.user_id,
            title=title,
            summary=summary,
            messages=messages,
        )
        await self._async_save()
        return conversation

    async def async_record_turn(self, conversation_id: str, actor: Actor, messages: Iterable[Message]) -> None:
        """Add messages to the conversation with this id, starting it if needed. Past the limit, old ones make room."""
        record_turn(
            self._state,
            conversation_id=conversation_id,
            now=self._clock(),
            source=actor.source,
            user_id=actor.user_id,
            messages=messages,
        )
        await self._async_save()

    async def async_rename_conversation(self, conversation_id: str, title: str) -> Conversation:
        """Give a conversation a new title."""
        conversation = rename_conversation(self._state, conversation_id, title)
        await self._async_save()
        return conversation

    def reviews(self, limit: int) -> list[Review]:
        """The latest reviews, newest first."""
        return [Review.from_json(item) for item in reversed(self._state.reviews)][:limit]

    def asked_today(self) -> int:
        """How many times Claude was asked today, for a review comment or a photo check. The daily cap counts both."""
        tz = dt_util.get_default_time_zone()
        today = self._clock().astimezone(tz).date()
        reviews = (Review.from_json(item) for item in self._state.reviews)
        return comments_on(reviews, today, tz) + asked_on(self.photo_checks(), today, tz) + self._asking

    @contextmanager
    def reserve_ask(self, cap: int) -> Iterator[bool]:
        """Count one question to Claude toward today's cap until its record is stored.

        Yields False when the cap is reached.

        The check and the count happen in one step, so two questions at the same time can't both pass the cap.
        """
        if self.asked_today() >= cap:
            yield False
            return
        self._asking += 1
        try:
            yield True
        finally:
            self._asking -= 1

    async def async_add_review(self, review: Review) -> None:
        """Store a review. Old ones are dropped, but never one from today."""
        tz = dt_util.get_default_time_zone()
        reviews = [*(Review.from_json(item) for item in self._state.reviews), review]
        today = self._clock().astimezone(tz).date()
        self._state.reviews = [item.to_json() for item in kept(reviews, today, tz)]
        await self._async_save()

    def camera(self) -> CameraSettings:
        """The camera settings."""
        return CameraSettings.from_json(self.state.get(Collection.SETTINGS, CAMERA_ID))

    def camera_targets(self, settings: CameraSettings) -> list[Target]:
        """The change that stores new camera settings. Raises InvalidInputError or NothingToChangeError."""
        check_camera(self.hass, settings)
        if settings == self.camera():
            raise NothingToChangeError("The camera settings already look like that")
        return [(Collection.SETTINGS, CAMERA_ID, settings.to_json())]

    def photo_checks(self) -> list[PhotoCheck]:
        """Every photo check kept, oldest first."""
        return [PhotoCheck.from_json(item) for item in self._state.photo_checks]

    def photo_check(self, check_id: str) -> PhotoCheck:
        """One photo check, or NotFoundError."""
        for check in self.photo_checks():
            if check.id == check_id:
                return check
        raise NotFoundError(f"No photo check with id {check_id}")

    def open_issues(self) -> list[PhotoCheck]:
        """The issues the camera found that wait for the owner, newest first."""
        return [check for check in reversed(self.photo_checks()) if check.state is IssueState.OPEN]

    def photo_path(self, check: PhotoCheck) -> Path | None:
        """Where the check's photo is stored, or None when it has none."""
        return photo_file(self.photo_dir, check)

    @callback
    def set_photo_checker(self, checker: PhotoChecker) -> CALLBACK_TYPE:
        """Let the tools run photo checks with the camera runner. Returns a function that stops it."""
        self._photo_checker = checker

        @callback
        def remove() -> None:
            self._photo_checker = None

        return remove

    async def async_check_photo(
        self, reason: CheckReason, area: Area | None = None, question: str | None = None
    ) -> PhotoCheck:
        """Take a photo now and ask Claude to look at it, or at the area cut from it and the owner's question."""
        if self._photo_checker is None:
            raise NotFoundError("Photo checks are not running")
        return await self._photo_checker(reason, area, question)

    async def async_save_photo_check(self, check: PhotoCheck) -> None:
        """Store a photo check, or update it by id, then let go of old checks and photos."""
        checks = [item for item in self.photo_checks() if item.id != check.id]
        checks.append(check)
        await self._async_keep_photos(checks)

    async def async_prune_photos(self) -> None:
        """Let go of old checks and the photos older than the camera keeps them."""
        await self._async_keep_photos(self.photo_checks())

    async def async_dismiss(self, check_id: str, user_id: str | None) -> PhotoCheck:
        """Close an issue as not a problem, so Claude ignores that finding next time. Its plan changes are rejected."""
        return await self._async_decline_issue(check_id, user_id, IssueState.DISMISSED)

    async def async_accept_finding(self, check_id: str, user_id: str | None, source: Source) -> PhotoCheck:
        """Close an issue as accepted, applying the plan changes proposed for it."""
        check = self._open_issue(check_id)
        before = self._state.to_json()
        try:
            for proposal in self._pending_for(check):
                accept_proposal(
                    self._state, proposal.id, history_id=ulid_now(), now=self._clock(), source=source, user_id=user_id
                )
        except TankkeeperError:
            self._state = TankState.from_json(before)
            raise
        closed = self._close(check, IssueState.ACCEPTED)
        await self._async_save()
        return closed

    async def async_reject_finding(self, check_id: str, user_id: str | None) -> PhotoCheck:
        """Close an issue as rejected, rejecting the plan changes proposed for it."""
        return await self._async_decline_issue(check_id, user_id, IssueState.REJECTED)

    async def _async_decline_issue(self, check_id: str, user_id: str | None, state: IssueState) -> PhotoCheck:
        check = self._open_issue(check_id)
        for proposal in self._pending_for(check):
            reject_proposal(self._state, proposal.id, now=self._clock(), user_id=user_id, any_user=True)
        closed = self._close(check, state)
        await self._async_save()
        return closed

    def _open_issue(self, check_id: str) -> PhotoCheck:
        check = self.photo_check(check_id)
        if check.state is not IssueState.OPEN:
            raise FindingClosedError(f"The photo check {check_id} has no open issue")
        return check

    def _pending_for(self, check: PhotoCheck) -> list[Proposal]:
        return [
            proposal
            for proposal_id in check.proposal_ids
            if (proposal := self._state.proposals.get(proposal_id)) is not None
            and proposal.state is ProposalState.PENDING
        ]

    def _close(self, check: PhotoCheck, state: IssueState) -> PhotoCheck:
        closed = replace(check, state=state)
        self._state.photo_checks = [
            closed.to_json() if item.id == check.id else item.to_json() for item in self.photo_checks()
        ]
        return closed

    async def _async_keep_photos(self, checks: list[PhotoCheck]) -> None:
        tz = dt_util.get_default_time_zone()
        now = self._clock()
        kept = without_old_photos(kept_checks(checks, now.astimezone(tz).date(), tz), now, self.camera().keep_days)
        self._state.photo_checks = [check.to_json() for check in kept]
        used = {path.name for check in kept if (path := self.photo_path(check)) is not None}
        used |= {path.name for check in kept for path in tile_files(self.photo_dir, check)}
        await self.hass.async_add_executor_job(remove_unused, self.photo_dir, used)
        await self._async_save()

    def ask_to_delete_conversation(self, conversation_id: str, actor: Actor) -> DeleteRequest:
        """A confirm code that deletes the conversation, for this person only."""
        self._state.conversation(conversation_id)
        now = self._clock()
        self._deletes = {key: value for key, value in self._deletes.items() if now < value.created + CODE_LIFETIME}
        request = DeleteRequest(
            conversation_id=conversation_id, user_id=actor.user_id, code=self._code_factory(), created=now
        )
        self._deletes[conversation_id, actor.user_id] = request
        return request

    async def async_delete_conversation(self, conversation_id: str, code: str, actor: Actor) -> None:
        """Delete a conversation with the code asked for. The changes it made stay in the history."""
        self._state.conversation(conversation_id)
        key = (conversation_id, actor.user_id)
        request = self._deletes.get(key)
        if request is None:
            raise CodeExpiredError(NO_DELETE)
        try:
            check_delete(request, code, now=self._clock())
        except CodeWrongError:
            self._deletes[key] = replace(request, failed_attempts=request.failed_attempts + 1)
            raise
        except CodeExpiredError, TooManyAttemptsError:
            del self._deletes[key]
            raise
        self._deletes = {item: value for item, value in self._deletes.items() if item[0] != conversation_id}
        delete_conversation(self._state, conversation_id)
        await self._async_save()

    def _check_conversation(self, actor: Actor) -> None:
        if actor.conversation_id is not None:
            self._state.conversation(actor.conversation_id)

    async def _async_save(self) -> None:
        await self._store.async_save(self._state.to_json())
        self.notify()


def _plan_targets(update: PlanUpdate) -> tuple[list[Target], str]:
    targets: list[Target] = [
        (Collection.SERIES, series_id, None if series is None else series.to_record())
        for series_id, series in update.series
    ]
    targets.extend(
        (Collection.TASKS, task_id, None if task is None else task.to_record()) for task_id, task in update.tasks
    )
    return targets, update.summary


def light_target(hass: HomeAssistant, light: Light, others: Iterable[Light]) -> Target:
    """The change that stores a light, after checking it, its entity and its helpers. Setup uses it too."""
    light.check()
    if light.active:
        if hass.states.get(light.entity_id) is None:
            raise InvalidInputError(f"No entity {light.entity_id}")
        if any(other.id != light.id and other.entity_id == light.entity_id for other in others):
            raise InvalidInputError(f"Another light already uses {light.entity_id}")
        if problems := helper_problems(hass, light):
            field, message = problems[0]
            raise InvalidLightError(field, message[:1].upper() + message[1:])
    return (Collection.LIGHTS, light.id, light.to_record())


def helper_problems(hass: HomeAssistant, light: Light) -> list[tuple[str, str]]:
    """Each helper of a light that is missing or can't hold its value, as the field and the problem."""
    helpers = light.helpers
    if helpers is None:
        return []
    problems: list[tuple[str, str]] = []
    if hass.states.get(helpers.automation) is None:
        problems.append(("automation", f"no automation {helpers.automation}"))
    for field, entity_id in (("on_helper", helpers.on), ("off_helper", helpers.off)):
        state = hass.states.get(entity_id)
        if state is None:
            problems.append((field, f"no helper {entity_id}"))
        elif state.state == STATE_UNAVAILABLE:
            problems.append((field, f"the helper {entity_id} is unavailable"))
        elif not state.attributes.get("has_time") or state.attributes.get("has_date"):
            problems.append((field, f"the helper {entity_id} must hold a time only: turn has_time on and has_date off"))
    days = [light.schedule] if light.one_day is None else [light.schedule, light.schedule_on(light.one_day.day)]
    for field, number, values in (
        ("brightness_helper", helpers.brightness, [day.brightness_pct for day in days]),
        ("ramp_helper", helpers.ramp, [day.ramp_minutes for day in days]),
    ):
        if number is None:
            continue
        state = hass.states.get(number)
        if state is None:
            problems.append((field, f"no helper {number}"))
            continue
        if "min" not in state.attributes or "max" not in state.attributes:
            problems.append((field, f"the helper {number} is unavailable"))
            continue
        low = float(state.attributes["min"])
        high = float(state.attributes["max"])
        problems.extend(
            (field, f"the helper {number} goes from {low:g} to {high:g}, so it can't hold {value}")
            for value in sorted({value for value in values if value is not None})
            if not low <= value <= high
        )
    return problems


def _dosed_products(state: TankState) -> dict[str, str]:
    return {
        product_id: str(product["name"])
        for product_id, product in state.records[Collection.PRODUCTS].items()
        if product.get("removed") is None and product.get("name")
    }
