"""The tools Claude uses, through Assist and the MCP server."""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timedelta
from typing import cast, override

from homeassistant.components.http.auth import async_sign_path
from homeassistant.core import HomeAssistant
from homeassistant.helpers.llm import LLMContext, Tool, ToolAnnotations, ToolInput, ToolResult
from homeassistant.util import dt as dt_util
from homeassistant.util.json import JsonObjectType, JsonValueType
from homeassistant.util.ulid import ulid_now
import probatio as p

from . import decisions as dec
from .away import Away
from .claude import ASSIST_CONVERSATION, CLOUD_MODEL_NOTE, EVENT_TRIGGERS, MAX_DAILY_CAP, MODEL_NOTE, triggers
from .const import DOMAIN
from .decisions import Decision, DecisionStatus
from .domain import (
    CODE_LIFETIME,
    SETUP_COLLECTIONS,
    TANK_ID,
    WATER_ID,
    ZONES,
    Change,
    Collection,
    Conversation,
    HistoryEntry,
    InvalidInputError,
    JsonValue,
    Message,
    NothingToChangeError,
    Proposal,
    ProposalState,
    Record,
    Source,
    Step,
    TankkeeperError,
    content_numbers,
    dose_for_volume,
    dosing_within_tank,
    merge_record,
    next_content_number,
)
from .feeding import FEED_LESS_ACTION, MAX_MEALS, MAX_OFFSET_MINUTES, Anchor, Feeding, Outcome
from .filters import (
    Care,
    Done,
    Filter,
    FilterType,
    Fitting,
    Flow,
    Interval,
    Media,
    MediaKind,
    care_items,
    media_id_for,
)
from .light_control import helper_number, helper_time
from .lights import (
    Control,
    Helpers,
    Light,
    LightEvent,
    LightEventKind,
    OneDayChange,
    Schedule,
    add_summary as light_add_summary,
    cancel_one_day_summary,
    change_summary as light_change_summary,
    next_change,
    one_day_summary,
    remove_summary as light_remove_summary,
    with_control,
)
from .photos import MAX_KEEP_DAYS, MAX_TEXT, PHOTO_PATH, Area, CameraSettings, CheckReason, PhotoCheck
from .plan import (
    MAX_EVERY_DAYS,
    PlanEvent,
    Reminders,
    Scope,
    Series,
    Slot,
    Task,
    TaskDose,
    TaskEdit,
    TaskStatus,
    Weekday,
    add_summary,
    format_time,
    import_tasks,
    parse_time,
    sort_tasks,
)
from .rules import RuleSettings, Stage
from .service import Actor, AwayEdit, TankkeeperService, Target

MCP_PLATFORM = "mcp_server"

PROMPT = """TankKeeper holds the records of the owner's fish tank: the tank, water, products, \
contents, a log of doses and tests, notes, the history of every change and past conversations.
- Answer in a few short sentences unless the owner asks for detail.
- Record doses, tests, new contents and notes as soon as the owner tells you about them.
- Each contents item has a number that is never given again, maybe other names (aliases) and maybe a zone: \
where it sits seen from above, back or front by left, middle or right, with the front on the camera side. \
When the owner names an item by number, name, alias or zone, find it in tankkeeper__list_contents, and ask \
which one when more than one matches. Name items by number and name, such as 3 Rotala.
- Every other change is a proposal. Call the change tool, read its summary and changes back to the \
owner, and call tankkeeper__apply_change with the confirm code only after the owner says yes. Never \
apply a change the owner has not seen.
- At the start of a conversation call tankkeeper__save_conversation with a title, and pass the \
conversation_id it returns to every other TankKeeper tool. Before you finish, call it again with a \
summary and the key messages. When you are given a conversation_id, use that one instead: every \
message is recorded already, so only set the title and summary.
- Before you answer, search past conversations for what the owner already said.
- To delete a conversation, call tankkeeper__delete_conversation, say which conversation it is and call it \
again with the code only after the owner says yes. The changes made in it stay.
- The plan is a list of tasks, each on a day in the task slot or the dose slot. A dose task holds a product_id \
from tankkeeper__list_products and an amount in ml: give add_task a dose, never a dose written as text. \
When the owner says a task is done or skipped, call tankkeeper__complete_task or tankkeeper__skip_task \
straight away. A completed task adds its own event to the log, so do not record it again. Adding, \
changing and removing tasks, reminder settings and importing a plan are proposals.
- A Home Assistant automation runs each tank light from helpers: on and off time helpers, and maybe brightness \
and ramp helpers. TankKeeper only sets the helpers to the schedule. Adding, changing and removing a light, and a \
one-day change, are proposals made with tankkeeper__set_light. No tool switches a light directly.
- A tank has zero or more filters. Each filter has inspect and service triggers, and each medium has clean \
and replace triggers, all in days since it was last done. Adding and changing a filter are proposals made \
with tankkeeper__set_filter. When the owner says what they did to a filter, call \
tankkeeper__record_filter_check straight away. Never clean biological media while the tank cycles.
- Feeding reminders are off until the tank has fish. Turning them on or off and changing the meals are \
proposals made with tankkeeper__set_feeding. Each meal counts from the light turning on or off. When the owner \
says how a meal went, call tankkeeper__record_feed straight away. The feeding rule says to feed less when \
nitrate rises fast between water changes or food is often left.
- An away period is days nobody is home. Before planning or changing tasks, read them with \
tankkeeper__list_away and plan around them. Adding, changing and removing one are proposals made with \
tankkeeper__set_away: it moves the plan's open tasks out of the period, adds the prep and catch-up tasks, and \
taking it away puts the tasks back. While away nothing is reminded or fed, a status message goes out each evening, \
and late tests and skipped doses on those days don't count.
- The status is the worst rule result: on course, watch or act. Each rule gives its reason and what to \
do. Read it with tankkeeper__get_status; tankkeeper__record_test returns it too. Change the limits with \
tankkeeper__set_rules and whether the tank is cycling with tankkeeper__set_tank.
- Decisions are numbered and keep their history. Adding, accepting and replacing a decision are \
proposals made with tankkeeper__set_decision. The answers to decisions come from the owner.
- To move the owner's earlier notes in, read them yourself and pass their content to \
tankkeeper__import_decisions and tankkeeper__import_log. Both are proposals.
- For several related changes, call tankkeeper__start_batch first. Every later change in the same \
conversation joins that one proposal, with one code. Read the whole batch back with \
tankkeeper__get_batch and apply it once, after one yes. The code lasts 15 minutes after the last change, \
and at most 2 hours. If a change returns batch_expired, call tankkeeper__start_batch again: it carries \
the changes into a new batch.
- When tankkeeper__get_tank says empty is true, set the tank up with tankkeeper__start_setup and build \
the whole plan in that one draft: products, contents, tasks, lights and decisions. In Assist, ask the \
owner one thing at a time. In Claude Code, read the notes the owner points to. Then read the whole \
draft back with tankkeeper__get_batch and apply it after one yes.
- A proposal still waiting 10 minutes after its last change goes to the owner's phone, where they can \
accept or reject it.
- With a camera, tankkeeper__get_photo takes a fresh photo when the owner asks how the tank looks; \
tell them what Claude saw and give photo_url. An issue the camera found waits for the owner. When they \
say it is not a problem, call tankkeeper__dismiss_finding. Camera settings are proposals made with \
tankkeeper__set_camera.
- Mark guesses as assumptions. Never invent a dose: use the product's label and the tank's records."""

SINGLE_STEP = "Read the changes back to the owner. Call tankkeeper__apply_change with the code only after they say yes."
BATCH_STEP = (
    "More changes in this conversation join this batch. When it is complete, read the whole batch back "
    "with tankkeeper__get_batch and call tankkeeper__apply_change with the code only after the owner says yes."
)

READ = ToolAnnotations(read_only=True, destructive=False, idempotent=True, open_world=False)
RECORD = ToolAnnotations(destructive=False, open_world=False)
PROPOSE = ToolAnnotations(destructive=False, open_world=False)
APPLY = ToolAnnotations(open_world=False)
DELETE = ToolAnnotations(destructive=True, idempotent=False, open_world=False)
DELETE_STEP = (
    "Tell the owner which conversation this deletes; the changes made in it stay. Call "
    "tankkeeper__delete_conversation again with the code only after the owner says yes."
)

type Handler = Callable[[TankkeeperService, Record, Actor], Awaitable[JsonObjectType]]

NON_EMPTY = p.All(str, p.Length(min=1))
LIGHT_ONLY = frozenset({"get_light"})
FILTER_ONLY = frozenset({"get_filter", "record_filter_check"})
FILTER_ACTIONS = ["add", "update", "remove"]
FILTER_HISTORY = 20
CAMERA_ONLY = frozenset(
    {"get_photo", "check_now", "check_area", "check_thorough", "list_photos", "get_photo_check", "dismiss_finding"}
)
PHOTO_LINK_MINUTES = 10
EMBED_NOTE = "embed shows the photo in TankKeeper's panel chat; other clients can ignore it."
LIGHT_HISTORY = 20
LIGHT_ACTIONS = ["add", "update", "remove", "one_day", "cancel_one_day"]
HELPERS_NEEDED = ("automation", "on_helper", "off_helper")
PLAN_DAYS = 7
IMPORT_DAYS_BEFORE = 7
IMPORT_DAYS_AFTER = 30
NOTIFY_DOMAIN = "notify"
POSITIVE = p.All(p.Coerce(float), p.Range(min=0, min_included=False))
NOT_NEGATIVE = p.All(p.Coerce(float), p.Range(min=0))
FRACTION = p.All(p.Coerce(float), p.Range(min=0, max=1, max_included=False))
SIZE = p.All(p.Coerce(float), p.Range(min=0, max=1, min_included=False))
PH = p.All(p.Coerce(float), p.Range(min=0, max=14))
CONVERSATION: dict[p.Marker, object] = {
    p.Optional(
        "conversation_id", description="The id from tankkeeper__save_conversation for this conversation"
    ): NON_EMPTY
}
REASON: dict[p.Marker, object] = {
    p.Required("reason", description="Why this change, in a sentence the owner will read"): NON_EMPTY,
    p.Optional("evidence", description="The test, decision or note the change rests on"): NON_EMPTY,
}
NOTE_FIELDS: dict[p.Marker, object] = {
    p.Optional("kind"): p.In(["question", "assumption"]),
    p.Optional("topic"): NON_EMPTY,
    p.Optional("text"): NON_EMPTY,
    p.Optional("how_to_resolve"): str,
}
LIMIT: dict[p.Marker, object] = {p.Optional("limit", default=20): p.All(int, p.Range(min=1, max=200))}
CONTENT_TYPES = ["plant", "rock", "wood", "substrate", "decoration", "fish", "other"]
DAYS = p.All(int, p.Range(min=0, max=365))
REPEAT: dict[p.Marker, object] = {
    p.Optional("every_days", description="Repeat every this many days"): p.All(int, p.Range(min=1, max=MAX_EVERY_DAYS)),
    p.Optional("weekdays", description="Repeat weekly on these days"): p.All([p.In(list(Weekday))], p.Length(min=1)),
}
AFTER = (
    "The series id of the repeating task this one follows, such as a water change after a test. When that task is "
    "done late and moves on, this one moves on with it"
)
DOSE: dict[p.Marker, object] = {
    p.Optional(
        "dose",
        description="Makes it a dose: the product_id, from list_products, and amount_ml. The text is the product "
        "name and amount, and the slot is dose",
    ): {p.Required("product_id"): NON_EMPTY, p.Required("amount_ml"): POSITIVE},
}
SCOPE: dict[p.Marker, object] = {
    p.Optional(
        "scope", default=Scope.THIS.value, description="this for one occurrence, future for it and every later one"
    ): p.In(list(Scope)),
}
DECISION_NUMBER = p.All(int, p.Range(min=1, max=9999))
PPM = p.All(p.Coerce(float), p.Range(min=0, min_included=False))
FEEDING_FIELDS: dict[p.Marker, object] = {
    p.Optional("enabled", description="Send feeding reminders and run the feeding check. Off without fish"): bool,
    p.Optional("meals", description="The meals each day, in order. Meal numbers count from 0"): p.All(
        [
            {
                p.Required("anchor", description="Count from the light turning on or off"): p.In(list(Anchor)),
                p.Required(
                    "offset_minutes", description="Minutes after the anchor, negative for before. 30 after on is usual"
                ): p.All(int, p.Range(min=-MAX_OFFSET_MINUTES, max=MAX_OFFSET_MINUTES)),
                p.Required("food"): NON_EMPTY,
                p.Optional("amount", description="How much, such as what they eat in 2 minutes"): str,
            }
        ],
        p.Length(min=1, max=MAX_MEALS),
    ),
    p.Optional("fast_days", description="Days with no food. One a week is usual"): [p.In(list(Weekday))],
    p.Optional("rise_watch", description="Nitrate rising faster than this, in ppm a day, says feed less"): p.All(
        p.Coerce(float), p.Range(min=0.1, max=50)
    ),
    p.Optional("food_left_watch", description="Meals with food left in 7 days that say feed less"): p.All(
        int, p.Range(min=1, max=42)
    ),
}
RULE_FIELDS: dict[p.Marker, object] = {
    p.Optional("nitrogen_watch", description="Ammonia or nitrite above this, in ppm, is Watch"): PPM,
    p.Optional("nitrogen_act", description="Ammonia or nitrite above this, in ppm, is Act"): PPM,
    p.Optional("ph_watch", description="pH under this while cycling is Watch"): PH,
    p.Optional("ph_act", description="pH under this while cycling is Act"): PH,
    p.Optional("stall_watch_days", description="Days of the same ammonia and no nitrite that are Watch"): DAYS,
    p.Optional("stall_act_days", description="Days of the same ammonia and no nitrite that are Act"): DAYS,
    p.Optional("test_watch_days", description="Days a planned test is late for Watch"): p.All(
        int, p.Range(min=1, max=365)
    ),
    p.Optional("test_act_days", description="Days a planned test is late for Act"): p.All(int, p.Range(min=1, max=365)),
    p.Optional("skip_watch", description="Doses of one product skipped in a row for Watch"): p.All(
        int, p.Range(min=1, max=30)
    ),
    p.Optional("skip_act", description="Doses of one product skipped in a row for Act"): p.All(
        int, p.Range(min=1, max=30)
    ),
    p.Optional("plan_watch_days", description="Days left in the plan for Watch"): DAYS,
    p.Optional("plan_act_days", description="Days left in the plan for Act"): DAYS,
}
TANK_SUMMARY = "Change the tank details"
WATER_SUMMARY = "Change the water values"
TEST_VALUES = ["ammonia", "nitrite", "nitrate", "ph", "kh", "gh", "phosphate", "temperature_c"]
TANK_FIELDS: dict[p.Marker, object] = {
    p.Optional("name"): NON_EMPTY,
    p.Optional("volume_litres", description="The volume of the tank, in litres"): POSITIVE,
    p.Optional(
        "dosing_volume_litres", description="The volume of water in the tank, in litres. Doses are worked out for it"
    ): POSITIVE,
    p.Optional("temperature_c", description="The target temperature"): NOT_NEGATIVE,
    p.Optional("notes", description="Notes for Claude, in the owner's words"): str,
    p.Optional("stage", description="cycling while the tank cycles, cycled after"): p.In(list(Stage)),
}
WATER_FIELDS: dict[p.Marker, object] = {
    p.Optional("source", description="Where the values come from"): p.In(["supplier", "tap_test"]),
    p.Optional("ph"): PH,
    p.Optional("gh", description="General hardness in dGH"): NOT_NEGATIVE,
    p.Optional("kh", description="Carbonate hardness in dKH"): NOT_NEGATIVE,
    p.Optional("nitrate", description="mg/l"): NOT_NEGATIVE,
    p.Optional("phosphate", description="mg/l"): NOT_NEGATIVE,
    p.Optional("notes"): str,
}
PRODUCT_FIELDS: dict[p.Marker, object] = {
    p.Optional("purpose", description="What the product is for"): NON_EMPTY,
    p.Optional("label_amount_ml", description="The label dose, in ml"): NOT_NEGATIVE,
    p.Optional("label_per_litres", description="The volume of water the label dose is for"): POSITIVE,
    p.Optional("label_frequency", description="How often the label says to dose"): NON_EMPTY,
    p.Optional("your_dose", description="The dose the owner uses, in their words"): str,
    p.Optional("notes", description="Notes for Claude, in the owner's words"): str,
    p.Optional("links"): [NON_EMPTY],
}
CONTENT_FIELDS: dict[p.Marker, object] = {
    p.Optional("type"): p.In(CONTENT_TYPES),
    p.Optional("name"): NON_EMPTY,
    p.Optional("count"): p.All(int, p.Range(min=0)),
    p.Optional("where", description="Where it sits in the tank, in the owner's words"): str,
    p.Optional("zone", description="Where it sits seen from above, or null when not placed"): p.Any(None, p.In(ZONES)),
    p.Optional("aliases", description="Other names the owner uses for it, such as the red one"): [NON_EMPTY],
    p.Optional("added", description="ISO date it went in"): NON_EMPTY,
    p.Optional("notes", description="Notes for Claude, in the owner's words"): str,
}


CARE_DAYS = p.All(int, p.Range(min=1, max=730))
INTERVAL = p.Maybe(
    {
        p.Required("watch_days", description="Days after it was last done that it is due"): CARE_DAYS,
        p.Required("act_days", description="Days after it was last done that it is late"): CARE_DAYS,
        p.Optional("note", description="The maker's advice, such as replace every 4-6 weeks"): p.Maybe(str),
    }
)
MEDIA_FIELDS: dict[p.Marker, object] = {
    p.Optional("id", description="Keep it to change a medium; leave it out for a new one"): NON_EMPTY,
    p.Required("name"): NON_EMPTY,
    p.Required("kind"): p.In(list(MediaKind)),
    p.Optional("clean", description="When to clean it, or null for never"): INTERVAL,
    p.Optional("replace", description="When to replace it, or null for never"): INTERVAL,
    p.Optional("cleaned", description="ISO date it was last cleaned"): p.Maybe(NON_EMPTY),
    p.Optional("replaced", description="ISO date it was last replaced or put in"): p.Maybe(NON_EMPTY),
}
FITTING_FIELDS: dict[p.Marker, object] = {
    p.Optional("id", description="Keep it to change a fitting; leave it out for a new one"): NON_EMPTY,
    p.Required("name", description="Such as Spray bar, Intake strainer or Hoses"): NON_EMPTY,
    p.Optional("clean", description="When to clean it, or null for never"): INTERVAL,
    p.Optional("cleaned", description="ISO date it was last cleaned"): p.Maybe(NON_EMPTY),
}
FILTER_FIELDS: dict[p.Marker, object] = {
    p.Optional("name", description="Make and model, such as AquaManta EFX 400"): NON_EMPTY,
    p.Optional("type"): p.In(list(FilterType)),
    p.Optional("set_up", description="ISO date it was set up or last fully serviced. Defaults to today"): NON_EMPTY,
    p.Optional("flow_lph", description="Rated flow in litres an hour"): p.Maybe(p.All(int, p.Range(min=1))),
    p.Optional("inspect", description="When to look at the flow and for leaks, or null"): INTERVAL,
    p.Optional("service", description="When to open it and clean the impeller and hoses, or null"): INTERVAL,
    p.Optional("inspected", description="ISO date it was last inspected"): p.Maybe(NON_EMPTY),
    p.Optional("serviced", description="ISO date it was last serviced"): p.Maybe(NON_EMPTY),
    p.Optional("flow", description="How the flow looked last"): p.Maybe(p.In(list(Flow))),
    p.Optional("media", description="Every medium, in order. Replaces the list"): [MEDIA_FIELDS],
    p.Optional("fittings", description="Every part outside the canister, such as the spray bar. Replaces the list"): [
        FITTING_FIELDS
    ],
    p.Optional("notes"): str,
}


@dataclass(frozen=True, slots=True, kw_only=True)
class Spec:
    """What a tool is called, what it takes and what it does."""

    name: str
    title: str
    description: str
    schema: dict[p.Marker, object]
    annotations: ToolAnnotations
    handler: Handler


class TankkeeperTool(Tool):
    """A TankKeeper tool. It checks its arguments, then calls the service."""

    integration = DOMAIN

    def __init__(self, spec: Spec, service: TankkeeperService) -> None:
        """Make the tool from its spec."""
        self.name = f"{DOMAIN}__{spec.name}"
        self.title = spec.title
        self.description = spec.description
        self.parameters = p.Schema(spec.schema)
        self.annotations = spec.annotations
        self._handler = spec.handler
        self._service = service
        self._drafts = spec.annotations is PROPOSE

    @override
    async def async_call(self, hass: HomeAssistant, tool_input: ToolInput, llm_context: LLMContext) -> ToolResult:
        """Run the tool. Problems come back as error results the assistant can explain."""
        try:
            data = cast(Record, self.parameters(tool_input.tool_args))
        except p.Invalid as err:
            return ToolResult(data={"error": "invalid_input", "message": str(err)}, error=True)
        actor = self.actor(data, llm_context)
        try:
            if not self._drafts:
                return ToolResult(data=await self._handler(self._service, data, actor))
            with self._service.drafting(actor):
                return ToolResult(data=await self._handler(self._service, data, actor))
        except TankkeeperError as err:
            return ToolResult(data={"error": err.key, "message": err.message}, error=True)

    def actor(self, data: Record, llm_context: LLMContext) -> Actor:
        """Who calls: the MCP server or Assist, as the signed-in person, in the conversation given or recorded."""
        return Actor(
            source=Source.MCP if llm_context.platform == MCP_PLATFORM else Source.ASSIST,
            user_id=None if llm_context.context is None else llm_context.context.user_id,
            conversation_id=_optional_str(data, "conversation_id") or _assist_conversation(llm_context),
        )


def _assist_conversation(llm_context: LLMContext) -> str | None:
    """The conversation TankKeeper's Assist agent records, when the call is part of the request it passed on."""
    assist = ASSIST_CONVERSATION.get()
    if assist is None or llm_context.context is None or llm_context.context.id != assist[1]:
        return None
    return assist[0]


def build_tools(service: TankkeeperService) -> list[Tool]:
    """Every TankKeeper tool, bound to one tank. Some need a light, a filter or a camera."""
    hidden: set[str] = set()
    if not service.has_lights():
        hidden |= LIGHT_ONLY
    if not service.active_filters():
        hidden |= FILTER_ONLY
    if service.camera().camera is None:
        hidden |= CAMERA_ONLY
    return [TankkeeperTool(spec, service) for spec in SPECS if spec.name not in hidden]


async def get_tank(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The tank, its water and how many records it has."""
    return {
        "tank": service.records(Collection.TANK).get(TANK_ID),
        "water": service.records(Collection.WATER).get(WATER_ID),
        "counts": {collection.value: len(service.records(collection)) for collection in Collection},
        "proposals_waiting": len(service.pending_proposals()),
        "empty": service.tank_is_empty(),
    }


async def list_products(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Every product, with the label dose worked out for the tank."""
    tank = service.records(Collection.TANK).get(TANK_ID, {})
    volume = tank.get("dosing_volume_litres") or tank.get("volume_litres")
    include_removed = data["include_removed"] is True
    products: list[JsonValue] = []
    for product_id, product in service.records(Collection.PRODUCTS).items():
        if not include_removed and product.get("removed") is not None:
            continue
        item: Record = {"id": product_id, **product}
        label = product.get("label_dose")
        if (
            isinstance(label, dict)
            and isinstance(volume, int | float)
            and isinstance(amount := label.get("amount_ml"), int | float)
            and isinstance(per := label.get("per_litres"), int | float)
        ):
            item["label_dose_for_tank_ml"] = dose_for_volume(amount, per, volume)
        products.append(item)
    return {"products": products, "dosing_volume_litres": volume}


async def list_contents(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """What is in the tank, and with include_removed what was taken out, each with its number."""
    include_removed = data["include_removed"] is True
    contents = service.records(Collection.CONTENTS)
    numbers = content_numbers(contents)
    return {
        "contents": [
            {"id": content_id, **content, "number": numbers[content_id]}
            for content_id, content in contents.items()
            if include_removed or content.get("removed") is None
        ]
    }


async def get_log(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Doses and tests, newest first. A test Claude wrote up has its review."""
    kind = data["kind"]
    since = _optional_moment(data, "since")
    until = _optional_moment(data, "until")
    entries = sorted(
        (
            {"id": entry_id, **entry, **_review_of(service, entry_id)}
            for entry_id, entry in service.records(Collection.LOG).items()
            if kind in ("all", entry.get("kind"))
        ),
        key=lambda entry: str(entry["time"]),
        reverse=True,
    )
    picked = [
        entry
        for entry in entries
        if (since is None or _moment(str(entry["time"])) >= since)
        and (until is None or _moment(str(entry["time"])) <= until)
    ]
    return {"entries": cast(list[JsonValue], picked[: _int(data, "limit")])}


def _review_of(service: TankkeeperService, entry_id: str) -> Record:
    review = service.test_review(entry_id)
    return {} if review is None else {"review": review}


async def list_notes(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Open questions and assumptions."""
    return {"notes": [{"id": note_id, **note} for note_id, note in service.records(Collection.NOTES).items()]}


async def list_proposals(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Proposals, newest first, without their confirm codes."""
    state = data["state"]
    proposals = [proposal for proposal in service.state.proposals.values() if state in ("all", proposal.state.value)]
    proposals.sort(key=lambda proposal: proposal.created, reverse=True)
    return {"proposals": [proposal_json(proposal) for proposal in proposals[: _int(data, "limit")]]}


async def get_history(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The newest changes, optionally for one collection or record."""
    collection = _optional_str(data, "collection")
    entries = service.history(
        None if collection is None else Collection(collection), _optional_str(data, "record_id"), _int(data, "limit")
    )
    return {
        "history": [
            {**_history_json(entry), "conversation_name": service.conversation_name(entry.conversation_id)}
            for entry in entries
        ]
    }


async def list_conversations(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The newest conversations, without their messages."""
    return {"conversations": [_conversation_summary(item) for item in service.conversations(_int(data, "limit"))]}


async def get_conversation(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """A conversation, its messages and the changes made in it."""
    conversation, changes = service.conversation(_str(data, "id"))
    return {
        **_conversation_summary(conversation),
        "messages": [message.to_json() for message in conversation.messages],
        "changes": [_history_json(entry) for entry in changes],
    }


async def search_conversations(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Conversations that mention the query."""
    found = service.search_conversations(_str(data, "query"), _int(data, "limit"))
    return {"conversations": [{**_conversation_summary(item), "match": match.to_json()} for item, match in found]}


async def rename_conversation(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Give a conversation a new title."""
    return _conversation_summary(await service.async_rename_conversation(_str(data, "id"), _str(data, "title")))


async def delete_conversation(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Without a code, ask for one that deletes the conversation. With it, delete the conversation."""
    conversation_id = _str(data, "id")
    code = _optional_str(data, "code")
    if code is not None:
        await service.async_delete_conversation(conversation_id, code, actor)
        return {"deleted": True, "conversation_id": conversation_id}
    request = service.ask_to_delete_conversation(conversation_id, actor)
    conversation, changes = service.conversation(conversation_id)
    return {
        "conversation_id": conversation_id,
        "name": conversation.name(),
        "messages": len(conversation.messages),
        "changes": len(changes),
        "code": request.code,
        "code_expires": (request.created + CODE_LIFETIME).isoformat(),
        "next_step": DELETE_STEP,
    }


async def record_dose(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Add a dose to the log."""
    product_id, product = _find_product(service, _str(data, "product"))
    entry: Record = {
        "kind": "dose",
        "time": _time_or_now(data),
        "product_id": product_id,
        "product": product.get("name"),
        "amount_ml": data["amount_ml"],
        "why": data.get("why"),
        "notes": data.get("notes"),
    }
    summary = f"Dose: {product.get('name')}"
    task_id = _optional_str(data, "task_id")
    return _recorded(
        await service.async_record(Collection.LOG, entry, actor, summary)
        if task_id is None
        else await service.async_record_dose(entry, task_id, actor, summary)
    )


async def record_test(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Add a water test to the log."""
    values = cast(Record, data["values"])
    if not values:
        raise InvalidInputError("A test needs at least one value")
    entry: Record = {
        "kind": "test",
        "time": _time_or_now(data),
        "source": data["source"],
        "values": values,
        "notes": data.get("notes"),
    }
    summary = f"Test ({data['source']})"
    task_id = _optional_str(data, "task_id")
    recorded = (
        await service.async_record(Collection.LOG, entry, actor, summary)
        if task_id is None
        else await service.async_record_test(entry, task_id, actor, summary)
    )
    found = service.check_in()
    this_test = found is not None and found.time == datetime.fromisoformat(str(entry["time"]))
    return {
        **_recorded(recorded),
        "status": service.status().to_json(),
        "check_in": found.to_json() if found is not None and this_test and data["source"] == "tank" else None,
    }


def new_content(data: Record) -> Record:
    """A contents record from add_content arguments. Setup uses it too."""
    return {
        "type": data["type"],
        "name": data["name"],
        "count": data.get("count"),
        "where": data.get("where", ""),
        "zone": data.get("zone"),
        "aliases": data.get("aliases", []),
        "added": _date_or_today(data, "added"),
        "removed": None,
        "notes": data.get("notes", ""),
    }


async def add_content(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Add a plant, rock or anything else that went into the tank."""
    return _recorded(await record_content(service, data, actor))


async def record_content(service: TankkeeperService, data: Record, actor: Actor) -> HistoryEntry:
    """Store a new contents item straight away. Adding to the tank is a record, not a proposal."""
    content = {**new_content(data), "number": next_content_number(service.records(Collection.CONTENTS))}
    return await service.async_record(Collection.CONTENTS, content, actor, f"Added {data['name']}")


async def add_note(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Add an open question or an assumption."""
    note: Record = {
        "kind": data["kind"],
        "topic": data["topic"],
        "text": data["text"],
        "how_to_resolve": data.get("how_to_resolve"),
    }
    return _recorded(await service.async_record(Collection.NOTES, note, actor, f"Note: {data['topic']}"))


async def save_conversation(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Start a conversation, or add a summary and messages to it.

    TankKeeper's Assist agent records its conversation itself, so messages for that one are left out.
    """
    assist = ASSIST_CONVERSATION.get()
    recorded = assist is not None and assist[0] == actor.conversation_id
    items = [] if recorded else cast(list[JsonValue], data["messages"])
    messages = [Message.from_json(cast(Record, item)) for item in items]
    conversation = await service.async_save_conversation(
        actor.conversation_id,
        actor,
        title=_optional_str(data, "title"),
        summary=_optional_str(data, "summary"),
        messages=messages,
    )
    return {"conversation_id": conversation.id, "messages": len(conversation.messages)}


async def set_tank(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose new tank details."""
    return await _propose(
        service,
        data,
        actor,
        tool="set_tank",
        summary=TANK_SUMMARY,
        targets=[tank_target(service, _fields(data, TANK_FIELDS))],
    )


def tank_target(service: TankkeeperService, updates: Record) -> Target:
    """The tank with the given fields replaced, or InvalidInputError when the water would not fit in it."""
    tank = merge_record(service.records(Collection.TANK).get(TANK_ID, {}), updates)
    if not dosing_within_tank(tank):
        raise InvalidInputError("The volume of water can't be larger than the volume of the tank")
    return (Collection.TANK, TANK_ID, tank)


async def set_water(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose new tap water values."""
    return await _propose(
        service,
        data,
        actor,
        tool="set_water",
        summary=WATER_SUMMARY,
        targets=[water_target(service, _fields(data, WATER_FIELDS))],
    )


def water_target(service: TankkeeperService, updates: Record) -> Target:
    """The tap water values with the given fields replaced."""
    return (Collection.WATER, WATER_ID, merge_record(service.records(Collection.WATER).get(WATER_ID, {}), updates))


def added_product_summary(product: Record) -> str:
    """The summary of adding a product."""
    return f"Add the product {product.get('name')}"


def changed_product_summary(product: Record) -> str:
    """The summary of changing a product."""
    return f"Change the product {product.get('name')}"


def changed_content_summary(content: Record) -> str:
    """The summary of changing a contents item."""
    return f"Change {content.get('name')}"


def new_product(data: Record) -> Record:
    """A product record from add_product arguments, or InvalidInputError. Setup uses it too."""
    product: Record = {
        "name": data["name"],
        "purpose": "",
        "label_dose": None,
        "your_dose": "",
        "notes": "",
        "links": [],
    }
    return _product_with(product, data)


async def add_product(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose a new product."""
    product = new_product(data)
    return await _propose(
        service,
        data,
        actor,
        tool="add_product",
        summary=added_product_summary(product),
        targets=[(Collection.PRODUCTS, ulid_now(), product)],
    )


async def update_product(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose changes to a product."""
    product_id = _str(data, "product_id")
    current = service.state.require(Collection.PRODUCTS, product_id)
    product = _product_with(merge_record(current, _fields(data, {p.Optional("name"): NON_EMPTY})), data)
    return await _propose(
        service,
        data,
        actor,
        tool="update_product",
        summary=changed_product_summary(product),
        targets=[(Collection.PRODUCTS, product_id, product)],
    )


async def update_content(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose changes to a contents item."""
    content_id = _str(data, "content_id")
    current = service.state.require(Collection.CONTENTS, content_id)
    updates = _fields(data, CONTENT_FIELDS)
    if "added" in updates:
        updates["added"] = _date_or_today(updates, "added")
    content = merge_record(current, updates)
    return await _propose(
        service,
        data,
        actor,
        tool="update_content",
        summary=changed_content_summary(content),
        targets=[(Collection.CONTENTS, content_id, content)],
    )


async def remove_content(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose taking an item out. It stays in the records with the date it went."""
    target, summary = removal(service, Collection.CONTENTS, _str(data, "content_id"), data)
    return await _propose(service, data, actor, tool="remove_content", summary=summary, targets=[target])


async def remove_product(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose that the owner stopped using a product. It stays in the records with the date."""
    target, summary = removal(service, Collection.PRODUCTS, _str(data, "product_id"), data)
    return await _propose(service, data, actor, tool="remove_product", summary=summary, targets=[target])


def removal(service: TankkeeperService, collection: Collection, record_id: str, data: Record) -> tuple[Target, str]:
    """A product or contents item marked removed on the given date or today, and the summary of the change.

    It stays in the records with the date it went.
    """
    current = service.state.require(collection, record_id)
    record = merge_record(current, {"removed": _date_or_today(data, "removed")})
    what = "the product " if collection is Collection.PRODUCTS else ""
    return (collection, record_id, record), f"Remove {what}{current.get('name')}"


async def update_note(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose changes to a note."""
    note_id = _str(data, "note_id")
    current = service.state.require(Collection.NOTES, note_id)
    note = merge_record(current, _fields(data, NOTE_FIELDS))
    return await _propose(
        service,
        data,
        actor,
        tool="update_note",
        summary=f"Change the note {note.get('topic')}",
        targets=[(Collection.NOTES, note_id, note)],
    )


async def remove_note(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose removing a note, such as an answered question. The history keeps it."""
    note_id = _str(data, "note_id")
    current = service.state.require(Collection.NOTES, note_id)
    return await _propose(
        service,
        data,
        actor,
        tool="remove_note",
        summary=f"Remove the note {current.get('topic')}",
        targets=[(Collection.NOTES, note_id, None)],
    )


async def undo_change(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose putting back what an earlier change did."""
    return _changed(await service.async_undo(_str(data, "history_id"), actor, _str(data, "reason")))


async def start_batch(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Open a batch that the change tools in this conversation add to."""
    batch = await service.async_start_batch(
        actor, summary=_str(data, "summary"), reason=_str(data, "reason"), setup=False
    )
    return _batch_json(service, batch)


async def start_setup(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Open the setup draft for a new or empty tank."""
    batch = await service.async_start_batch(
        actor, summary=f"Set up {service.tank_name()}", reason=_str(data, "reason"), setup=True
    )
    return _batch_json(service, batch)


async def get_batch(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The batch waiting in this conversation, with every change, to read back."""
    return _batch_json(service, service.batch(actor))


async def apply_change(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Apply a proposal the owner said yes to."""
    entry = await service.async_apply(_str(data, "proposal_id"), _str(data, "code"), actor)
    return {"applied": True, "history": _history_json(entry)}


async def reject_change(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Close a proposal the owner said no to."""
    proposal = await service.async_reject(_str(data, "proposal_id"), actor)
    return {"rejected": True, "proposal": proposal_json(proposal)}


async def get_plan(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Tasks from start to end, by day and slot time, and the reminder settings."""
    start = _day(data, "start", dt_util.now().date())
    end = _day(data, "end", start + timedelta(days=PLAN_DAYS - 1))
    _check_range(start, end)
    reminders_on = service.reminders_on
    tasks = sort_tasks((task for task in service.tasks(start, end) if start <= task.day <= end), reminders_on)
    products = service.dosed_products()
    return {
        "start": start.isoformat(),
        "end": end.isoformat(),
        "tasks": [_task_json(task, reminders_on(task.day), products) for task in tasks],
        "series": [
            _series_json(series, products)
            for series in sorted(service.series(), key=lambda item: (item.start, item.id))
        ],
        "reminders": service.reminders().to_json(),
    }


async def add_task(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose a new to-do or dose, or a repeating one. A dose is in the dose slot, with text from its dose."""
    dose = _task_dose(service, data)
    if (dose is None) == ("text" not in data):
        raise InvalidInputError("Give text for a to-do or dose for a dose, not both")
    text = _str(data, "text").strip() if dose is None else dose.text
    slot = _optional_str(data, "slot")
    day = _day(data, "date", dt_util.now().date())
    chosen_slot = Slot.DOSE if dose is not None and slot is None else Slot(slot or Slot.TASK)
    task_dose = None if dose is None else dose.dose
    note = _optional_str(data, "note") or ""
    weekdays = _weekdays(data)
    every_days = cast(int | None, data.get("every_days"))
    if every_days is None and weekdays is None:
        if "until" in data or "after" in data:
            raise InvalidInputError("An end day or a task to follow needs every_days or weekdays")
        task = Task(id=ulid_now(), day=day, slot=chosen_slot, text=text, note=note, dose=task_dose)
        return await _propose(
            service, data, actor, tool="add_task", summary=add_summary(task), targets=[_task_target(task)]
        )
    until = _optional_day(data, "until")
    after = _optional_str(data, "after")
    if after is not None and service.state.get(Collection.SERIES, after) is None:
        raise InvalidInputError(f"No repeating task {after} to follow")
    series = Series(
        id=ulid_now(),
        start=day,
        slot=chosen_slot,
        text=text,
        note=note,
        every_days=every_days,
        weekdays=weekdays or (),
        until=until,
        after=after,
        dose=task_dose,
    )
    return await _propose(
        service,
        data,
        actor,
        tool="add_task",
        summary=f"Add the repeating task {text} {series.repeat_text()} from {day.isoformat()}",
        targets=[(Collection.SERIES, series.id, series.to_record())],
    )


async def update_task(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose changes to a task, or to an occurrence of a repeating task and every later one."""
    slot = _optional_str(data, "slot")
    state = _optional_str(data, "state")
    text = _optional_str(data, "text")
    dose = _task_dose(service, data)
    if dose is not None and text is not None:
        raise InvalidInputError("A dose's text comes from its product and amount: give dose or text, not both")
    edit = TaskEdit(
        text=dose.text if dose is not None else None if text is None else text.strip(),
        day=_optional_day(data, "date"),
        slot=Slot.DOSE if dose is not None and slot is None else None if slot is None else Slot(slot),
        dose=None if dose is None else dose.dose,
        status=None if state is None else TaskStatus(state),
        note=_optional_str(data, "note"),
        pinned=cast(bool | None, data.get("pinned")),
        every_days=cast(int | None, data.get("every_days")),
        weekdays=_weekdays(data),
        until=_optional_day(data, "until"),
        endless="until" in data and _cleared(data, "until") is None,
        after=_cleared(data, "after"),
        alone="after" in data and _cleared(data, "after") is None,
    )
    targets, summary = service.task_change(_str(data, "task_id"), edit, Scope(_str(data, "scope")))
    return await _propose(service, data, actor, tool="update_task", summary=summary, targets=targets)


async def remove_task(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose taking a task, or an occurrence of a repeating task and every later one, out of the plan."""
    targets, summary = service.task_removal(_str(data, "task_id"), Scope(_str(data, "scope")))
    return await _propose(service, data, actor, tool="remove_task", summary=summary, targets=targets)


async def complete_task(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Mark a task complete, straight away."""
    return _recorded(
        await service.async_finish_task(_str(data, "task_id"), TaskStatus.COMPLETE, _optional_str(data, "note"), actor)
    )


async def skip_task(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Mark a task skipped, straight away."""
    return _recorded(
        await service.async_finish_task(_str(data, "task_id"), TaskStatus.SKIP, _optional_str(data, "note"), actor)
    )


async def set_reminders(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose new reminder devices or times."""
    current = service.reminders()
    reminders = Reminders(
        notify=_notify_services(service, data, "notify", current.notify),
        status_notify=_notify_services(service, data, "status_notify", current.status_notify),
        task_time=_time(data, "task_time", current.task_time),
        dose_time=_time(data, "dose_time", current.dose_time),
        resend_time=_time(data, "resend_time", current.resend_time),
    )
    return await _propose(
        service,
        data,
        actor,
        tool="set_reminders",
        summary="Change the reminders",
        targets=service.reminder_targets(reminders),
    )


async def get_status(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The status, each rule's result, what the newest water test changed, the limits and the stage."""
    stage = service.stage()
    found = service.check_in()
    return {
        **service.status().to_json(),
        "check_in": None if found is None else found.to_json(),
        "stage": None if stage is None else stage.value,
        "settings": service.rule_settings().to_json(),
    }


async def set_rules(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose new rule limits."""
    current = service.rule_settings().to_json()
    settings = RuleSettings.from_json(merge_record(current, _fields(data, RULE_FIELDS)))
    return await _propose(
        service,
        data,
        actor,
        tool="set_rules",
        summary="Change the rule limits",
        targets=service.rule_targets(settings),
    )


async def get_claude(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The Claude settings, and where the models are set."""
    agent = service.chat_agent()
    note = MODEL_NOTE if service.cloud_link() is None else CLOUD_MODEL_NOTE
    return {**service.claude().to_json(), "chat_agent": None if agent is None else agent.id, "model_note": note}


async def get_reviews(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The newest reviews, with what started each, the rules' result and Claude's comment."""
    return {"reviews": [review.to_json() for review in service.reviews(_int(data, "limit"))]}


async def set_claude(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose new Claude settings. An empty agent, AI task entity or daily time clears it."""
    current = service.claude()
    daily_time = current.daily_time if "daily_time" not in data else _time_or_none(_cleared(data, "daily_time"))
    settings = replace(
        current,
        agent=_cleared(data, "agent") if "agent" in data else current.agent,
        ai_task=_cleared(data, "ai_task") if "ai_task" in data else current.ai_task,
        review_on=triggers(cast(list[JsonValue], data["review_on"])) if "review_on" in data else current.review_on,
        comments=bool(data.get("comments", current.comments)),
        daily_time=daily_time,
        daily_cap=int(cast(int, data.get("daily_cap", current.daily_cap))),
    )
    return await _propose(
        service,
        data,
        actor,
        tool="set_claude",
        summary="Change the Claude settings",
        targets=service.claude_targets(settings),
    )


async def get_camera(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The camera settings, the latest photo check and the open issues."""
    checks = service.photo_checks()
    return {
        **service.camera().to_json(),
        "latest": photo_json(service, checks[-1]) if checks else None,
        "open": [photo_json(service, check) for check in service.open_issues()],
    }


async def set_camera(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose new camera settings. An empty camera or check time clears it."""
    current = service.camera()
    check_time = current.check_time if "check_time" not in data else _time_or_none(_cleared(data, "check_time"))
    settings = CameraSettings(
        camera=_cleared(data, "camera") if "camera" in data else current.camera,
        check_time=check_time,
        after_test=bool(data.get("after_test", current.after_test)),
        alerts=bool(data.get("alerts", current.alerts)),
        keep_days=int(cast(int, data.get("keep_days", current.keep_days))),
        check_plants=bool(data.get("check_plants", current.check_plants)),
        check_fish=bool(data.get("check_fish", current.check_fish)),
        thorough_days=current.thorough_days
        if "thorough_days" not in data
        else tuple(Weekday(str(day)) for day in cast(list[JsonValue], data["thorough_days"])),
    )
    return await _propose(
        service,
        data,
        actor,
        tool="set_camera",
        summary="Change the camera settings",
        targets=service.camera_targets(settings),
    )


async def check_now(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Take a photo now and store what Claude sees in it."""
    return photo_json(service, await service.async_check_photo(CheckReason.MANUAL))


async def check_thorough(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Take a full-resolution photo now and ask Claude to look closely at it, tile by tile."""
    return photo_json(service, await service.async_check_photo(CheckReason.THOROUGH))


async def check_area(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Cut a box from a full-resolution photo taken now and ask Claude about it."""
    x, y, width, height = (float(cast(float, data[key])) for key in ("x", "y", "width", "height"))
    if x + width > 1 or y + height > 1:
        raise InvalidInputError("The box must fit in the frame: x + width and y + height are at most 1")
    question = data.get("question")
    area = Area(x=x, y=y, width=width, height=height)
    return photo_json(
        service,
        await service.async_check_photo(CheckReason.AREA, area, question if isinstance(question, str) else None),
    )


async def get_photo(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Take a fresh photo for the chat. It never alerts."""
    return photo_json(service, await service.async_check_photo(CheckReason.CHAT))


async def list_photos(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The photo checks kept, newest first."""
    checks = list(reversed(service.photo_checks()))[: _int(data, "limit")]
    return {"photos": [photo_json(service, check) for check in checks]}


async def get_photo_check(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """One photo check, by its id."""
    return photo_json(service, service.photo_check(_str(data, "check_id")))


async def dismiss_finding(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Close an issue as not a problem, so Claude does not raise it again."""
    return photo_json(service, await service.async_dismiss(_str(data, "check_id"), actor.user_id))


def photo_json(service: TankkeeperService, check: PhotoCheck) -> JsonObjectType:
    """A photo check with its photo, or None for both when it has none.

    photo_url works without signing in for PHOTO_LINK_MINUTES. embed shows the photo in TankKeeper's panel chat.
    """
    if service.photo_path(check) is None:
        return {**check.to_json(), "photo_url": None, "embed": None}
    photo_url = async_sign_path(service.hass, f"{PHOTO_PATH}/{check.id}", timedelta(minutes=PHOTO_LINK_MINUTES))
    return {**check.to_json(), "photo_url": photo_url, "embed": photo_embed(check.id)}


def photo_embed(check_id: str) -> str:
    """The text that shows a photo in TankKeeper's panel chat."""
    return f"![The tank](tankkeeper:photo/{check_id})"


async def list_decisions(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Every decision, by number."""
    status = _optional_str(data, "status")
    decisions = dec.decisions_of(service.records(Collection.DECISIONS))
    return {
        "decisions": [
            decisions[number].summary()
            for number in sorted(decisions)
            if status in (None, decisions[number].status.value)
        ]
    }


async def get_decision(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """One decision in full, with the numbers it replaced."""
    decisions = dec.decisions_of(service.records(Collection.DECISIONS))
    decision = dec.find(decisions, _int(data, "number"))
    replaced: list[JsonValue] = list(dec.replaces(decisions, decision.number))
    return {**decision.to_record(), "replaces": replaced}


async def set_decision(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose adding, accepting or replacing a decision."""
    decisions = dec.decisions_of(service.records(Collection.DECISIONS))
    action = _str(data, "action")
    if action == "add":
        missing = [key for key in ("title", "decision", "why") if key not in data]
        if missing:
            raise InvalidInputError(f"A new decision needs {', '.join(missing)}")
        new = Decision(
            number=dec.next_number(decisions),
            title=_str(data, "title"),
            day=dec.parse_day(_date_or_today(data, "date")),
            status=DecisionStatus(_str(data, "status")),
            decision=_str(data, "decision"),
            why=_str(data, "why"),
            open=tuple(str(item) for item in cast(list[JsonValue], data.get("open", []))),
        )
        replaces = [int(cast(int, number)) for number in cast(list[JsonValue], data.get("replaces", []))]
        changed = dec.add(decisions, new, replaces)
        summary = f"Add decision {new.record_id}: {new.title}"
        if replaces:
            summary += ", replacing " + ", ".join(dec.record_id(number) for number in replaces)
    else:
        if "number" not in data:
            raise InvalidInputError(f"{action} needs the number of the decision")
        number = _int(data, "number")
        if action == "update":
            if "replaces" in data or "replaced_by" in data:
                raise InvalidInputError("update changes the text only. Use add with replaces, or replace")
            current = dec.find(decisions, number)
            changed = [_updated_decision(current, data)]
            summary = f"Change decision {current.record_id}: {changed[0].title}"
        elif action == "accept":
            accepted = dec.accept(decisions, number)
            changed = [accepted]
            summary = f"Accept decision {accepted.record_id}: {accepted.title}"
        else:
            if "replaced_by" not in data:
                raise InvalidInputError("replace needs replaced_by, the number of the decision that replaces it")
            replaced_by = _int(data, "replaced_by")
            changed = [dec.replace_with(decisions, number, replaced_by)]
            summary = f"Replace decision {dec.record_id(number)} with {dec.record_id(replaced_by)}"
    return await _propose(
        service, data, actor, tool="set_decision", summary=summary, targets=[_decision_target(d) for d in changed]
    )


async def import_decisions(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose adding or updating decisions given in full, such as from the owner's notes."""
    imported = [Decision.from_record(cast(Record, item)) for item in cast(list[JsonValue], data["decisions"])]
    dec.check_import(dec.decisions_of(service.records(Collection.DECISIONS)), imported)
    count = len(imported)
    return await _propose(
        service,
        data,
        actor,
        tool="import_decisions",
        summary=f"Import {count} decision{'' if count == 1 else 's'}",
        targets=[_decision_target(decision) for decision in sorted(imported, key=lambda item: item.number)],
    )


async def import_log(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose adding the owner's earlier log as doses, tests and events.

    Each stored record leaves out one equal imported record, so importing the same log again adds nothing.
    """
    unmatched = list(service.records(Collection.LOG).values())
    records = [record for entry in cast(list[JsonValue], data["entries"]) for record in _log_records(service, entry)]
    new: list[Record] = []
    for record in records:
        if record in unmatched:
            unmatched.remove(record)
        else:
            new.append(record)
    count = len(new)
    proposal = await _propose(
        service,
        data,
        actor,
        tool="import_log",
        summary=f"Import {count} log record{'' if count == 1 else 's'}",
        targets=[(Collection.LOG, ulid_now(), record) for record in new],
    )
    return {**proposal, "skipped": len(records) - count}


def _log_records(service: TankkeeperService, value: JsonValue) -> list[Record]:
    """The log records for one day of the owner's log: an event, each dose and the test."""
    entry = cast(Record, value)
    moment = _moment(f"{dec.parse_day(_str(entry, 'date')).isoformat()}T{_str(entry, 'time')}").isoformat()
    why, notes = entry.get("why"), entry.get("notes")
    doses = cast(list[JsonValue], entry.get("doses", []))
    tests = cast(Record | None, entry.get("tests"))
    records: list[Record] = []
    if any(key in entry for key in ("tasks", "water_litres", "water_change_percent")) or not (doses or tests):
        records.append(
            {
                "kind": "event",
                "time": moment,
                "tasks": entry.get("tasks", []),
                "water_litres": entry.get("water_litres"),
                "water_change_percent": entry.get("water_change_percent"),
                "why": why,
                "notes": notes,
            }
        )
    for item in doses:
        dose = cast(Record, item)
        name = _str(dose, "product")
        try:
            product_id, product = _find_product(service, name)
        except InvalidInputError:
            product_id, product = None, {"name": name}
        records.append(
            {
                "kind": "dose",
                "time": moment,
                "product_id": product_id,
                "product": product.get("name"),
                "amount_ml": dose["ml"],
                "why": why,
                "notes": notes,
            }
        )
    if tests is not None:
        records.append(
            {"kind": "test", "time": moment, "source": entry["source"], "values": tests, "why": why, "notes": notes}
        )
    return records


async def import_plan(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose importing tasks from another calendar, keeping Complete:, Skip: and 📌."""
    calendar = _str(data, "calendar")
    if not calendar.startswith("calendar.") or service.hass.states.get(calendar) is None:
        raise InvalidInputError(f"No calendar {calendar}")
    today = dt_util.now().date()
    start = _day(data, "start", today - timedelta(days=IMPORT_DAYS_BEFORE))
    end = _day(data, "end", today + timedelta(days=IMPORT_DAYS_AFTER))
    _check_range(start, end)
    response = await service.hass.services.async_call(
        "calendar",
        "get_events",
        {"start_date_time": _local_midnight(start), "end_date_time": _local_midnight(end + timedelta(days=1))},
        target={"entity_id": calendar},
        blocking=True,
        return_response=True,
    )
    events = [
        PlanEvent(
            day=_event_day(str(event["start"])),
            summary=str(event.get("summary") or ""),
            description=str(event.get("description") or ""),
        )
        for event in cast(list[dict[str, object]], cast(dict[str, object], (response or {})[calendar])["events"])
    ]
    tasks = import_tasks(service.tasks(), events, ulid_now)
    return await _propose(
        service,
        data,
        actor,
        tool="import_plan",
        summary=f"Import {len(tasks)} tasks from {calendar}",
        targets=[_task_target(task) for task in tasks],
    )


async def get_filter(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The filters, their media, and when each care item is due."""
    filter_id = _optional_str(data, "filter_id")
    filters = service.active_filters() if filter_id is None else [service.filter(filter_id)]
    today = service.today()
    cycling = service.stage() is Stage.CYCLING
    return {
        "today": today.isoformat(),
        "cycling": cycling,
        "filters": [_filter_json(service, filter_, today, cycling=cycling) for filter_ in filters],
    }


async def set_filter(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose adding, changing or removing a filter."""
    filter_, summary = planned_filter(service, data)
    filter_.check()
    target: Target = (Collection.FILTERS, filter_.id, filter_.to_record())
    return await _propose(service, data, actor, tool="set_filter", summary=summary, targets=[target])


async def record_filter_check(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Record a filter check straight away: the care done moves its dates, and the care tasks it settles complete."""
    current = service.filter(_str(data, "filter_id"))
    moment = _time_or_now(data)
    day = dt_util.as_local(_moment(moment)).date()
    done = [
        Done(
            care=Care(_str(item, "care")),
            media_id=_optional_str(item, "media_id"),
            fitting_id=_optional_str(item, "fitting_id"),
        )
        for item in cast(list[Record], data.get("done", []))
    ]
    flow_value = _optional_str(data, "flow")
    flow = None if flow_value is None else Flow(flow_value)
    recorded = await service.async_record_filter_check(
        current.id, moment=moment, day=day, done=done, flow=flow, notes=_optional_str(data, "notes"), actor=actor
    )
    return {**_recorded(recorded), "status": service.status().to_json()}


def planned_filter(service: TankkeeperService, data: Record) -> tuple[Filter, str]:
    """The filter after a set_filter action, and the summary of the change."""
    action = _str(data, "action")
    today = service.today()
    if action == "add":
        missing = [key for key in ("name", "type") if key not in data]
        if missing:
            raise InvalidInputError(f"A new filter needs {', '.join(missing)}")
        blank = Filter(id=ulid_now(), name=_str(data, "name"), type=FilterType(_str(data, "type")), set_up=today)
        filter_ = _filter_with(blank, data)
        return filter_, f"Add the filter {filter_.name}"
    filter_id = _optional_str(data, "filter_id")
    if filter_id is None:
        raise InvalidInputError(f"{action} needs the filter_id")
    current = service.filter(filter_id)
    if action == "remove":
        return replace(current, removed=today), f"Remove the filter {current.name}"
    changed = _filter_with(current, data)
    if changed == current:
        raise NothingToChangeError(f"Nothing to change on {current.name}")
    return changed, f"Change the filter {changed.name}"


def _filter_with(current: Filter, data: Record) -> Filter:
    """The filter with each field set_filter gives. A null interval or date clears it."""
    flow = _cleared(data, "flow") if "flow" in data else (None if current.flow is None else current.flow.value)
    flow_lph = data.get("flow_lph", current.flow_lph)
    media = current.media
    if "media" in data:
        media = _media_with(current.media, cast(list[Record], data["media"]))
    fittings = current.fittings
    if "fittings" in data:
        fittings = _fittings_with(current.fittings, cast(list[Record], data["fittings"]))
    return replace(
        current,
        name=_optional_str(data, "name") or current.name,
        type=FilterType(_optional_str(data, "type") or current.type),
        set_up=_day(data, "set_up", current.set_up),
        flow_lph=flow_lph if isinstance(flow_lph, int) else None,
        inspect=_interval(data["inspect"]) if "inspect" in data else current.inspect,
        service=_interval(data["service"]) if "service" in data else current.service,
        inspected=_optional_day(data, "inspected") if "inspected" in data else current.inspected,
        serviced=_optional_day(data, "serviced") if "serviced" in data else current.serviced,
        flow=None if flow is None else Flow(flow),
        media=media,
        fittings=fittings,
        notes=_str(data, "notes") if "notes" in data else current.notes,
    )


def _media_with(current: tuple[Media, ...], items: list[Record]) -> tuple[Media, ...]:
    """The media list from set_filter. A given id keeps that medium and changes the fields given."""
    known = {media.id: media for media in current}
    result: list[Media] = []
    for item in items:
        media_id = _optional_str(item, "id")
        if media_id is not None and media_id not in known:
            raise InvalidInputError(f"No medium {media_id}. Leave the id out to add one")
        name = _str(item, "name")
        old = known.get(media_id) if media_id is not None else None
        base = old or Media(
            id=media_id_for(name, [*known, *(media.id for media in result)]), name=name, kind=MediaKind.OTHER
        )
        result.append(
            replace(
                base,
                name=name,
                kind=MediaKind(_str(item, "kind")),
                clean=_interval(item["clean"]) if "clean" in item else base.clean,
                replace=_interval(item["replace"]) if "replace" in item else base.replace,
                cleaned=_optional_day(item, "cleaned") if "cleaned" in item else base.cleaned,
                replaced=_optional_day(item, "replaced") if "replaced" in item else base.replaced,
            )
        )
    return tuple(result)


def _fittings_with(current: tuple[Fitting, ...], items: list[Record]) -> tuple[Fitting, ...]:
    """The fittings list from set_filter. A given id keeps that fitting and changes the fields given."""
    known = {fitting.id: fitting for fitting in current}
    result: list[Fitting] = []
    for item in items:
        fitting_id = _optional_str(item, "id")
        if fitting_id is not None and fitting_id not in known:
            raise InvalidInputError(f"No fitting {fitting_id}. Leave the id out to add one")
        name = _str(item, "name")
        old = known.get(fitting_id) if fitting_id is not None else None
        base = old or Fitting(id=media_id_for(name, [*known, *(fitting.id for fitting in result)]), name=name)
        result.append(
            replace(
                base,
                name=name,
                clean=_interval(item["clean"]) if "clean" in item else base.clean,
                cleaned=_optional_day(item, "cleaned") if "cleaned" in item else base.cleaned,
            )
        )
    return tuple(result)


def _interval(value: JsonValue) -> Interval | None:
    return Interval.from_json(value)


def _filter_json(service: TankkeeperService, filter_: Filter, today: date, *, cycling: bool) -> JsonObjectType:
    return {
        "id": filter_.id,
        **filter_.to_record(),
        "care": [item.to_json(today) for item in care_items(filter_, today, cycling=cycling)],
        "history": [
            {**_history_json(entry), "reason": service.reason_for(entry)}
            for entry in service.history(Collection.FILTERS, filter_.id, FILTER_HISTORY)
        ],
    }


async def get_light(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The lights, today's schedule, the on/off log and the changes missed or made late."""
    light_id = _optional_str(data, "light_id")
    lights = service.active_lights() if light_id is None else [service.light(light_id)]
    now = dt_util.now()
    since = service.now() - timedelta(days=_int(data, "days"))
    log = service.light_log()
    change = next_change(service.active_lights(), now)
    return {
        "today": now.date().isoformat(),
        "dose_time": format_time(service.reminders_on(now.date()).dose_time),
        "lights": [
            _light_json(service, light, log, since, await service.async_light_on_periods(light, since, service.now()))
            for light in lights
        ],
        "next_change": None
        if change is None
        else {
            "time": change.time.isoformat(),
            "on": [light.id for light in change.on],
            "off": [light.id for light in change.off],
        },
    }


async def set_light(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose adding, changing or removing a light, or a change for one day."""
    light, summary = planned_light(service, data)
    return await _propose(service, data, actor, tool="set_light", summary=summary, targets=service.light_targets(light))


def planned_light(service: TankkeeperService, data: Record) -> tuple[Light, str]:
    """The light after a set_light action, and the summary of the change. The options flow uses it too."""
    action = _str(data, "action")
    if action == "add":
        light = new_light(data)
        return light, light_add_summary(light)
    light_id = _optional_str(data, "light_id")
    if light_id is None:
        raise InvalidInputError(f"{action} needs the light_id")
    return _changed_light(service.light(light_id), action, data)


def new_light(data: Record) -> Light:
    """A light from set_light add arguments, or InvalidInputError. Setup uses it too."""
    missing = [key for key in ("entity_id", "model", "on", "off", *HELPERS_NEEDED) if key not in data]
    if missing:
        raise InvalidInputError(f"A new light needs {', '.join(missing)}")
    control = Control(_optional_str(data, "control") or Control.ON_OFF)
    schedule = Schedule(on=_time(data, "on", time()), off=_time(data, "off", time()))
    return Light(
        id=ulid_now(),
        entity_id=_str(data, "entity_id"),
        model=_str(data, "model"),
        control=control,
        schedule=_schedule_with(schedule, data),
        added=dt_util.now().date(),
        helpers=_helpers_with(None, data),
    )


def _helpers_with(current: Helpers | None, data: Record) -> Helpers | None:
    """The helpers after set_light arguments. A null brightness or ramp helper clears it."""
    if not any(key in data for key in (*HELPERS_NEEDED, "brightness_helper", "ramp_helper")):
        return current

    def pick(key: str, old: str | None) -> str | None:
        return _optional_str(data, key) if key in data else old

    automation = pick("automation", None if current is None else current.automation)
    on = pick("on_helper", None if current is None else current.on)
    off = pick("off_helper", None if current is None else current.off)
    if automation is None or on is None or off is None:
        raise InvalidInputError("Helpers need the automation, on_helper and off_helper")
    return Helpers(
        automation=automation,
        on=on,
        off=off,
        brightness=pick("brightness_helper", None if current is None else current.brightness),
        ramp=pick("ramp_helper", None if current is None else current.ramp),
    )


def _changed_light(current: Light, action: str, data: Record) -> tuple[Light, str]:
    today = dt_util.now().date()
    if action == "remove":
        return replace(current, removed=today), light_remove_summary(current)
    if action == "cancel_one_day":
        if current.one_day is None:
            raise NothingToChangeError(f"{current.model} has no one-day change")
        return replace(current, one_day=None), cancel_one_day_summary(current)
    if action == "one_day":
        day = _day(data, "date", today)
        if day < today:
            raise InvalidInputError("A one-day change is for today or a later day")
        brightness = data.get("brightness_pct")
        change = OneDayChange(
            day=day,
            on=_time(data, "on", current.schedule.on),
            off=_time(data, "off", current.schedule.off),
            brightness_pct=brightness if isinstance(brightness, int) else None,
        )
        return replace(current, one_day=change), one_day_summary(current, change)
    control = Control(_optional_str(data, "control") or current.control)
    helpers = _helpers_with(current.helpers, data)
    schedule = _schedule_with(with_control(current.schedule, control), data)
    light = replace(
        current,
        entity_id=_optional_str(data, "entity_id") or current.entity_id,
        model=_optional_str(data, "model") or current.model,
        control=control,
        schedule=schedule if helpers is None else replace(schedule, rgb_color=None),
        helpers=helpers,
    )
    return light, light_change_summary(light)


def _schedule_with(schedule: Schedule, data: Record) -> Schedule:
    brightness = data.get("brightness_pct", schedule.brightness_pct)
    return replace(
        schedule,
        on=_time(data, "on", schedule.on),
        off=_time(data, "off", schedule.off),
        brightness_pct=brightness if isinstance(brightness, int) else None,
        ramp_minutes=_int(data, "ramp_minutes") if "ramp_minutes" in data else schedule.ramp_minutes,
    )


def _light_json(
    service: TankkeeperService,
    light: Light,
    log: list[LightEvent],
    since: datetime,
    periods: list[tuple[datetime, datetime]],
) -> JsonObjectType:
    today = dt_util.now().date()
    schedule = light.schedule_on(today)
    hass = service.hass
    state = hass.states.get(light.entity_id)
    status = service.light_status(light.id)
    events = [event for event in log if event.light_id == light.id and event.time >= since]
    helpers = light.helpers
    automation = None if helpers is None else hass.states.get(helpers.automation)
    return {
        "id": light.id,
        **light.to_record(),
        "needs_helpers": helpers is None,
        "schedule": None if helpers is None else _helper_schedule(hass, helpers),
        "automation": None
        if helpers is None
        else {
            "entity_id": helpers.automation,
            "state": None if automation is None else automation.state,
            "id": None if automation is None else _optional_json_str(automation.attributes.get("id")),
        },
        "today": OneDayChange(
            day=today, on=schedule.on, off=schedule.off, brightness_pct=schedule.brightness_pct
        ).to_json(),
        "state": None if state is None else state.state,
        "problem": status.problem,
        "problems": list[JsonValueType](
            status.messages(
                light.model,
                light.entity_id,
                None if helpers is None else helpers.automation,
                dt_util.get_default_time_zone(),
            )
        ),
        "status": status.to_json(),
        "history": [
            {**_history_json(entry), "reason": service.reason_for(entry)}
            for entry in service.history(Collection.LIGHTS, light.id, LIGHT_HISTORY)
        ],
        "log": [event.to_json() for event in events],
        "missed_or_late": [
            event.to_json() for event in events if event.kind in (LightEventKind.MISSED, LightEventKind.LATE)
        ],
        "on_periods": [[start.isoformat(), end.isoformat()] for start, end in periods],
    }


def _helper_schedule(hass: HomeAssistant, helpers: Helpers) -> JsonObjectType:
    """The schedule as the helpers hold it. A value is null when its helper is missing or holds none."""
    on = helper_time(hass.states.get(helpers.on))
    off = helper_time(hass.states.get(helpers.off))
    brightness = None if helpers.brightness is None else helper_number(hass.states.get(helpers.brightness))
    ramp = None if helpers.ramp is None else helper_number(hass.states.get(helpers.ramp))
    return {
        "on": None if on is None else format_time(on),
        "off": None if off is None else format_time(off),
        "brightness_pct": None if brightness is None else round(brightness),
        "ramp_minutes": None if ramp is None else round(ramp),
    }


def _optional_json_str(value: object) -> str | None:
    return value if isinstance(value, str) else None


async def _propose(
    service: TankkeeperService, data: Record, actor: Actor, *, tool: str, summary: str, targets: list[Target]
) -> JsonObjectType:
    change = await service.async_change(
        targets,
        actor,
        tool=tool,
        summary=summary,
        reason=_str(data, "reason"),
        evidence=_optional_str(data, "evidence"),
    )
    return _changed(change)


def _changed(change: Proposal | HistoryEntry) -> JsonObjectType:
    if isinstance(change, HistoryEntry):
        return {"applied": True, "history": _history_json(change)}
    return proposal_json(change, with_code=True)


def _updated_decision(decision: Decision, data: Record) -> Decision:
    return replace(
        decision,
        title=_str(data, "title") if "title" in data else decision.title,
        decision=_str(data, "decision") if "decision" in data else decision.decision,
        why=_str(data, "why") if "why" in data else decision.why,
        open=tuple(str(item) for item in cast(list[JsonValue], data["open"])) if "open" in data else decision.open,
        day=dec.parse_day(_date_or_today(data, "date")) if "date" in data else decision.day,
    )


def _decision_target(decision: Decision) -> Target:
    return (Collection.DECISIONS, decision.record_id, decision.to_record())


def _task_target(task: Task) -> Target:
    return (Collection.TASKS, task.id, task.to_record())


@dataclass(frozen=True, slots=True, kw_only=True)
class _NamedDose:
    """A dose a tool was given, checked against the products in use, and the task text it makes."""

    dose: TaskDose
    product: str

    @property
    def text(self) -> str:
        return self.dose.text(self.product)


def _task_dose(service: TankkeeperService, data: Record) -> _NamedDose | None:
    """The dose a tool was given, or None. Refuses a product not in the inventory, or one removed from it."""
    given = cast(dict[str, JsonValue] | None, data.get("dose"))
    if given is None:
        return None
    dose = TaskDose(product_id=str(given["product_id"]), amount_ml=float(cast(float, given["amount_ml"])))
    product = service.dosed_products().get(dose.product_id)
    if product is None:
        known = service.state.get(Collection.PRODUCTS, dose.product_id)
        raise InvalidInputError(
            f"No product {dose.product_id}: use a product_id from list_products"
            if known is None
            else f"{known.get('name')} was removed: pick a product in use"
        )
    return _NamedDose(dose=dose, product=product)


def _dose_json(dose: TaskDose | None, products: Mapping[str, str]) -> JsonValueType:
    """A task's dose, with its product's name, or null for a removed product's."""
    if dose is None:
        return None
    return {"product_id": dose.product_id, "product": products.get(dose.product_id), "amount_ml": dose.amount_ml}


def _task_json(task: Task, reminders: Reminders, products: Mapping[str, str]) -> JsonObjectType:
    record = task.to_record()
    return {
        "id": task.id,
        "date": record["date"],
        "slot": record["slot"],
        "time": reminders.to_json()[f"{task.slot.value}_time"],
        "text": record["text"],
        "state": record["state"],
        "note": record["note"],
        "done_at": record["done_at"],
        "due": None if task.due is None else task.due.isoformat(),
        "series_id": task.series_id,
        "pinned": task.pinned,
        "dose": _dose_json(task.dose, products),
    }


def _series_json(series: Series, products: Mapping[str, str]) -> JsonObjectType:
    return {
        "id": series.id,
        **series.to_record(),
        "after": series.after,
        "repeat": series.repeat_text(),
        "dose": _dose_json(series.dose, products),
    }


def _weekdays(data: Record) -> tuple[Weekday, ...] | None:
    value = data.get("weekdays")
    return None if value is None else tuple(Weekday(str(day)) for day in cast(list[JsonValue], value))


def _optional_day(data: Record, key: str) -> date | None:
    """The ISO date, or None when it is missing, empty or null."""
    if _cleared(data, key) is None:
        return None
    return _day(data, key, date.min)


def _day(data: Record, key: str, default: date) -> date:
    value = _optional_str(data, key)
    if value is None:
        return default
    day = dt_util.parse_date(value)
    if day is None:
        raise InvalidInputError(f"{value} is not an ISO date")
    return day


def _check_range(start: date, end: date) -> None:
    if start > end:
        raise InvalidInputError("The start must not be after the end")


def _time(data: Record, key: str, default: time) -> time:
    value = _optional_str(data, key)
    if value is None:
        return default
    try:
        return parse_time(value)
    except ValueError as err:
        raise InvalidInputError(str(err)) from None


def _time_or_none(value: str | None) -> time | None:
    if value is None:
        return None
    try:
        return parse_time(value)
    except ValueError as err:
        raise InvalidInputError(str(err)) from None


def _notify_services(service: TankkeeperService, data: Record, key: str, default: tuple[str, ...]) -> tuple[str, ...]:
    if key not in data:
        return default
    return tuple(_notify_service(service, str(name)) for name in cast(list[JsonValue], data[key]))


def _notify_service(service: TankkeeperService, name: str) -> str:
    action = name.removeprefix(f"{NOTIFY_DOMAIN}.")
    if not service.hass.services.has_service(NOTIFY_DOMAIN, action):
        raise InvalidInputError(f"No notify service {action}")
    return action


def _local_midnight(day: date) -> str:
    return datetime.combine(day, time(), dt_util.get_default_time_zone()).isoformat()


def _event_day(start: str) -> date:
    """The local day of an event start. An all-day start has no time and is read as local midnight."""
    return dt_util.as_local(dt_util.parse_datetime(start, raise_on_error=True)).date()


def _product_with(product: Record, data: Record) -> Record:
    updates = _fields(data, {key: value for key, value in PRODUCT_FIELDS.items() if not str(key).startswith("label")})
    label_updates = {
        str(key).removeprefix("label_"): data[str(key)]
        for key in ("label_amount_ml", "label_per_litres", "label_frequency")
        if str(key) in data
    }
    result = merge_record(product, updates)
    if label_updates:
        current = product.get("label_dose")
        label = merge_record(current if isinstance(current, dict) else {}, label_updates)
        if not isinstance(label.get("amount_ml"), int | float) or not isinstance(label.get("per_litres"), int | float):
            raise InvalidInputError("A label dose needs label_amount_ml and label_per_litres")
        result["label_dose"] = label
    return result


def _find_product(service: TankkeeperService, product: str) -> tuple[str, Record]:
    products = service.records(Collection.PRODUCTS)
    if product in products:
        return product, products[product]
    matches = [
        (pid, item)
        for pid, item in products.items()
        if item.get("removed") is None and str(item.get("name", "")).casefold() == product.casefold()
    ]
    if len(matches) != 1:
        raise InvalidInputError(f"No single product called {product}. Use list_products for the ids")
    return matches[0]


def _fields(data: Record, schema: dict[p.Marker, object]) -> Record:
    return {str(key): data[str(key)] for key in schema if str(key) in data}


def _recorded(entry: HistoryEntry) -> JsonObjectType:
    return {"recorded": True, "record_id": entry.changes[0].record_id, "history_id": entry.id}


def _change_json(change: Change) -> JsonObjectType:
    return {
        "collection": change.collection.value,
        "record_id": change.record_id,
        "before": change.before,
        "after": change.after,
    }


def _history_json(entry: HistoryEntry) -> JsonObjectType:
    return {
        "id": entry.id,
        "time": entry.time.isoformat(),
        "source": entry.source.value,
        "conversation_id": entry.conversation_id,
        "summary": entry.summary,
        "proposal_id": entry.proposal_id,
        "user_id": entry.user_id,
        "changes": [_change_json(change) for change in entry.changes],
    }


def _batch_json(service: TankkeeperService, batch: Proposal) -> JsonObjectType:
    is_open = batch.is_open(service.now())
    result = proposal_json(batch, with_code=is_open)
    result["open"] = is_open
    if batch.setup:
        records = service.batch_records(batch).records
        result["still_empty"] = [collection.value for collection in SETUP_COLLECTIONS if not records[collection]]
    return result


def _step_json(step: Step) -> JsonObjectType:
    result: JsonObjectType = {
        "time": step.time.isoformat(),
        "tool": step.tool,
        "summary": step.summary,
        "reason": step.reason,
    }
    if step.evidence is not None:
        result["evidence"] = step.evidence
    return result


def proposal_json(proposal: Proposal, *, with_code: bool = False) -> JsonObjectType:
    """A proposal as the tools and the panel show it. The confirm code only with with_code, while it waits."""
    result: JsonObjectType = {
        "proposal_id": proposal.id,
        "state": proposal.state.value,
        "created": proposal.created.isoformat(),
        "source": proposal.source.value,
        "conversation_id": proposal.conversation_id,
        "tool": proposal.tool,
        "summary": proposal.summary,
        "reason": proposal.reason,
        "evidence": proposal.evidence,
        "changes": [_change_json(change) for change in proposal.changes],
        "batch": proposal.batch,
        "decided_by": proposal.decided_by,
    }
    if proposal.ask_reason is not None:
        result["ask_reason"] = proposal.ask_reason
    if proposal.history_id is not None:
        result["history_id"] = proposal.history_id
    if proposal.batch:
        result["setup"] = proposal.setup
        result["updated"] = proposal.last_change().isoformat()
        result["steps"] = [_step_json(step) for step in proposal.steps]
    if with_code and proposal.state is ProposalState.PENDING:
        result["code"] = proposal.code
        result["code_expires"] = proposal.code_expires().isoformat()
        result["next_step"] = BATCH_STEP if proposal.batch else SINGLE_STEP
    return result


def _conversation_summary(conversation: Conversation) -> JsonObjectType:
    return {
        "id": conversation.id,
        "source": conversation.source.value,
        "started": conversation.started.isoformat(),
        "updated": conversation.updated.isoformat(),
        "title": conversation.title,
        "name": conversation.name(),
        "summary": conversation.summary,
    }


def _str(data: Record, key: str) -> str:
    return cast(str, data[key])


def _optional_str(data: Record, key: str) -> str | None:
    return cast(str | None, data.get(key))


def _cleared(data: Record, key: str) -> str | None:
    """The string, or None when it is empty or null."""
    return _optional_str(data, key) or None


def _int(data: Record, key: str) -> int:
    return cast(int, data[key])


def _moment(value: str) -> datetime:
    parsed = dt_util.parse_datetime(value)
    if parsed is None:
        raise InvalidInputError(f"{value} is not an ISO date or time")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt_util.get_default_time_zone())
    return dt_util.as_utc(parsed)


def _optional_moment(data: Record, key: str) -> datetime | None:
    value = _optional_str(data, key)
    return None if value is None else _moment(value)


def _time_or_now(data: Record) -> str:
    value = _optional_str(data, "time")
    return (dt_util.utcnow() if value is None else _moment(value)).isoformat()


def _date_or_today(data: Record, key: str) -> str:
    value = _optional_str(data, key)
    if value is None:
        return dt_util.now().date().isoformat()
    day = dt_util.parse_date(value)
    if day is None:
        raise InvalidInputError(f"{value} is not an ISO date")
    return date.isoformat(day)


async def get_feeding(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """The feeding settings, today's meals and the signs of too much food."""
    today = service.today()
    outcomes = {(feed.day, feed.meal): feed.outcome.value for feed in service.feeds()}
    signs = service.feeding_signs()
    rise = signs.rise
    return {
        **service.feeding().to_json(),
        "today": today.isoformat(),
        "meals_today": [
            {
                "meal": due.index,
                "time": format_time(due.at),
                "food": due.meal.food,
                "amount": due.meal.amount,
                "outcome": outcomes.get((today, due.index)),
            }
            for due in service.meals_on(today)
        ],
        "signs": {
            "too_much": signs.too_much,
            "nitrate_per_day": None if rise is None else round(rise.per_day, 2),
            "nitrate_since": None if rise is None else rise.since.isoformat(),
            "food_left": signs.food_left,
            "reasons": list(signs.reasons),
            "action": FEED_LESS_ACTION if signs.too_much else None,
        },
    }


async def set_feeding(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose new feeding settings."""
    feeding = Feeding.from_json(merge_record(service.feeding().to_json(), _fields(data, FEEDING_FIELDS)))
    summary = (
        "Change feeding"
        if feeding.enabled == service.feeding().enabled
        else ("Turn feeding reminders on" if feeding.enabled else "Turn feeding reminders off")
    )
    return await _propose(
        service, data, actor, tool="set_feeding", summary=summary, targets=service.feeding_targets(feeding)
    )


async def record_feed(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Record what happened at a meal straight away."""
    day = date.fromisoformat(_date_or_today(data, "date"))
    meal = cast(int, data["meal"])
    recorded = await service.async_feed(day, meal, Outcome(_str(data, "outcome")), actor, _optional_str(data, "notes"))
    return _recorded(recorded)


async def list_away(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Every away period, earliest first, and the one today falls in."""
    today = service.away_on(service.today())
    return {
        "away": [_away_json(period) for period in service.away_periods()],
        "away_today": None if today is None else today.id,
    }


async def set_away(service: TankkeeperService, data: Record, actor: Actor) -> JsonObjectType:
    """Propose adding, changing or removing an away period, with the plan moved around it."""
    action = _str(data, "action")
    if action == "remove":
        period = service.away_period(_str(data, "away_id"))
        edit = service.away_removal(period.id)
        return await _away_change(
            service, data, actor, summary=_away_summary(f"Remove away {period.summary()}", edit), edit=edit
        )
    current = None if action == "add" else service.away_period(_str(data, "away_id"))
    start = _optional_day(data, "start") or (None if current is None else current.start)
    end = _optional_day(data, "end") or (None if current is None else current.end)
    if start is None or end is None:
        raise InvalidInputError("An away period needs a start and an end")
    note = _optional_str(data, "note")
    period = Away(
        id=ulid_now() if current is None else current.id,
        start=start,
        end=end,
        note=(note or "") if current is None or note is not None else current.note,
    )
    prep, catch_up = ([], []) if current is None else current.added_texts(service.state.records[Collection.TASKS])
    edit = service.away_targets(
        period,
        prep=cast(list[str], data.get("prep", prep)),
        catch_up=cast(list[str], data.get("catch_up", catch_up)),
        replacing=current,
    )
    verb = "Add" if current is None else "Change to"
    return await _away_change(
        service, data, actor, summary=_away_summary(f"{verb} away {period.summary()}", edit), edit=edit
    )


def _away_summary(start: str, edit: AwayEdit) -> str:
    """What the change does, such as "Add away ..., changing 3 tasks", with what it puts back and takes away."""
    parts = [] if edit.period is None else [f"changing {_count_text(len(edit.changed), 'task')}"]
    if edit.put_back:
        parts.append(f"putting back {_count_text(edit.put_back, 'task')}")
    if edit.removed:
        parts.append(f"taking away {_count_text(edit.removed, 'added task')}")
    return ", ".join([start, " and ".join(parts)]) if parts else start


async def _away_change(
    service: TankkeeperService,
    data: Record,
    actor: Actor,
    *,
    summary: str,
    edit: AwayEdit,
) -> JsonObjectType:
    """Propose the change, or with preview only say what it would change: the period it would store, if any."""
    if not data.get("preview"):
        return await _propose(service, data, actor, tool="set_away", summary=summary, targets=edit.targets)
    return {"preview": True, "summary": summary, "away": None if edit.period is None else _away_json(edit.period)}


def _away_json(period: Away) -> JsonObjectType:
    return {
        "id": period.id,
        "start": period.start.isoformat(),
        "end": period.end.isoformat(),
        "note": period.note,
        "last_home": period.last_home.isoformat(),
        "first_back": period.first_back.isoformat(),
        "tasks_changed": [change.task_id for change in period.changes],
        "changes": [
            {
                "task_id": change.task_id,
                "text": str((change.after or change.before or {}).get("text", "")),
                "from": None if change.origin is None else change.origin.isoformat(),
                "to": _record_date(change.after),
                "skipped": change.after is not None and change.after.get("state") == TaskStatus.SKIP.value,
            }
            for change in period.changes
        ],
    }


def _record_date(record: Record | None) -> str | None:
    return None if record is None else str(record["date"])


def _count_text(count: int, noun: str) -> str:
    return f"{count} {noun}" if count == 1 else f"{count} {noun}s"


SPECS: tuple[Spec, ...] = (
    Spec(
        name="get_tank",
        title="Get the tank",
        annotations=READ,
        handler=get_tank,
        description="The tank's details, the water values, how many records there are and how many proposals wait.",
        schema={},
    ),
    Spec(
        name="list_products",
        title="List products",
        annotations=READ,
        handler=list_products,
        description="Every product with its label dose, the owner's dose, notes, and the label dose worked out for "
        "the volume of water in the tank. With include_removed, also the products the owner stopped using.",
        schema={p.Optional("include_removed", default=False): bool},
    ),
    Spec(
        name="list_contents",
        title="List contents",
        annotations=READ,
        handler=list_contents,
        description="Plants, rocks, wood, substrate, decorations and fish in the tank.",
        schema={p.Optional("include_removed", default=False): bool},
    ),
    Spec(
        name="get_log",
        title="Get the log",
        annotations=READ,
        handler=get_log,
        description="Doses, water tests and events (completed tasks, and tasks done, fills and water changes from an "
        "imported log), newest first. since and until are ISO dates or times.",
        schema={
            p.Optional("kind", default="all"): p.In(["all", "dose", "test", "event"]),
            p.Optional("since"): NON_EMPTY,
            p.Optional("until"): NON_EMPTY,
            p.Optional("limit", default=50): p.All(int, p.Range(min=1, max=500)),
        },
    ),
    Spec(
        name="list_notes",
        title="List notes",
        annotations=READ,
        handler=list_notes,
        description="Open questions and assumptions about the tank.",
        schema={},
    ),
    Spec(
        name="list_proposals",
        title="List proposals",
        annotations=READ,
        handler=list_proposals,
        description="Proposed changes, newest first. Confirm codes are only given to the conversation that made "
        "the proposal.",
        schema={p.Optional("state", default="pending"): p.In(["all", *ProposalState]), **LIMIT},
    ),
    Spec(
        name="get_history",
        title="Get the history",
        annotations=READ,
        handler=get_history,
        description="The newest changes to the records, with the record before and after, who made each change "
        "and in which conversation. Use a history id with tankkeeper__undo_change.",
        schema={p.Optional("collection"): p.In(list(Collection)), p.Optional("record_id"): NON_EMPTY, **LIMIT},
    ),
    Spec(
        name="list_conversations",
        title="List conversations",
        annotations=READ,
        handler=list_conversations,
        description="Past conversations about the tank, newest first.",
        schema={**LIMIT},
    ),
    Spec(
        name="get_conversation",
        title="Get a conversation",
        annotations=READ,
        handler=get_conversation,
        description="A past conversation, its key messages and the changes made in it.",
        schema={p.Required("id"): NON_EMPTY},
    ),
    Spec(
        name="search_conversations",
        title="Search conversations",
        annotations=READ,
        handler=search_conversations,
        description="Find past conversations that mention some words, newest first.",
        schema={p.Required("query"): NON_EMPTY, p.Optional("limit", default=10): p.All(int, p.Range(min=1, max=50))},
    ),
    Spec(
        name="rename_conversation",
        title="Rename a conversation",
        annotations=RECORD,
        handler=rename_conversation,
        description="Give a past conversation a new title, as the owner asks.",
        schema={p.Required("id"): NON_EMPTY, p.Required("title"): p.All(NON_EMPTY, p.Length(max=200))},
    ),
    Spec(
        name="delete_conversation",
        title="Delete a conversation",
        annotations=DELETE,
        handler=delete_conversation,
        description="Delete a past conversation. Without code, returns a confirm code and deletes nothing; with "
        "the code, after the owner says yes, deletes it. The changes made in it stay in the history.",
        schema={p.Required("id"): NON_EMPTY, p.Optional("code"): NON_EMPTY},
    ),
    Spec(
        name="record_dose",
        title="Record a dose",
        annotations=RECORD,
        handler=record_dose,
        description="Record a dose the owner gave, straight away.",
        schema={
            p.Required("product", description="The product id or exact name"): NON_EMPTY,
            p.Required("amount_ml"): POSITIVE,
            p.Optional("time", description="ISO time of the dose. Defaults to now"): NON_EMPTY,
            p.Optional("why"): str,
            p.Optional("notes"): str,
            p.Optional(
                "task_id", description="The dose task this dose is for. It completes it if it is still open"
            ): NON_EMPTY,
            **CONVERSATION,
        },
    ),
    Spec(
        name="record_test",
        title="Record a test",
        annotations=RECORD,
        handler=record_test,
        description="Record water test results, straight away. ammonia, nitrite, nitrate and phosphate are in "
        "mg/l (ppm), kh in dKH, gh in dGH. check_in says what this test changed in the status; it is null for a "
        "tap test, or one older than the newest tank test.",
        schema={
            p.Required("values"): {p.Optional(name): NOT_NEGATIVE for name in TEST_VALUES} | {p.Optional("ph"): PH},
            p.Optional("source", default="tank"): p.In(["tank", "tap"]),
            p.Optional("time", description="ISO time of the test. Defaults to now"): NON_EMPTY,
            p.Optional("notes"): str,
            p.Optional(
                "task_id",
                description="The test task these results are for. A tank test completes it if it is still open",
            ): NON_EMPTY,
            **CONVERSATION,
        },
    ),
    Spec(
        name="add_content",
        title="Add contents",
        annotations=RECORD,
        handler=add_content,
        description="Record something the owner put in the tank, straight away.",
        schema={
            p.Required("type"): p.In(CONTENT_TYPES),
            p.Required("name"): NON_EMPTY,
            **{key: value for key, value in CONTENT_FIELDS.items() if str(key) not in ("type", "name")},
            **CONVERSATION,
        },
    ),
    Spec(
        name="add_note",
        title="Add a note",
        annotations=RECORD,
        handler=add_note,
        description="Record an open question or an assumption, straight away.",
        schema={
            p.Required("kind"): p.In(["question", "assumption"]),
            p.Required("topic"): NON_EMPTY,
            p.Required("text"): NON_EMPTY,
            p.Optional("how_to_resolve"): str,
            **CONVERSATION,
        },
    ),
    Spec(
        name="save_conversation",
        title="Save the conversation",
        annotations=RECORD,
        handler=save_conversation,
        description="Without conversation_id, start a conversation and get its id. With it, update the title or "
        "summary and add messages.",
        schema={
            p.Optional("title"): p.All(NON_EMPTY, p.Length(max=200)),
            p.Optional("summary"): p.All(str, p.Length(max=4000)),
            p.Optional("messages", default=list, description="Up to 20 key messages, not the whole transcript"): p.All(
                [
                    {
                        p.Required("role"): p.In(["user", "assistant"]),
                        p.Required("text"): p.All(NON_EMPTY, p.Length(max=2000)),
                    }
                ],
                p.Length(max=20),
            ),
            **CONVERSATION,
        },
    ),
    Spec(
        name="set_tank",
        title="Propose tank details",
        annotations=PROPOSE,
        handler=set_tank,
        description="Propose new tank details. Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={**TANK_FIELDS, **REASON, **CONVERSATION},
    ),
    Spec(
        name="set_water",
        title="Propose water values",
        annotations=PROPOSE,
        handler=set_water,
        description="Propose new tap water values. Returns a confirm code; nothing changes until "
        "tankkeeper__apply_change.",
        schema={**WATER_FIELDS, **REASON, **CONVERSATION},
    ),
    Spec(
        name="add_product",
        title="Propose a product",
        annotations=PROPOSE,
        handler=add_product,
        description="Propose a new product. A label dose needs label_amount_ml and label_per_litres. Returns a "
        "confirm code; nothing changes until tankkeeper__apply_change.",
        schema={p.Required("name"): NON_EMPTY, **PRODUCT_FIELDS, **REASON, **CONVERSATION},
    ),
    Spec(
        name="update_product",
        title="Propose product changes",
        annotations=PROPOSE,
        handler=update_product,
        description="Propose changes to a product. Returns a confirm code; nothing changes until "
        "tankkeeper__apply_change.",
        schema={
            p.Required("product_id"): NON_EMPTY,
            p.Optional("name"): NON_EMPTY,
            **PRODUCT_FIELDS,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="update_content",
        title="Propose contents changes",
        annotations=PROPOSE,
        handler=update_content,
        description="Propose changes to a contents item, such as a new count. Returns a confirm code; nothing "
        "changes until tankkeeper__apply_change.",
        schema={p.Required("content_id"): NON_EMPTY, **CONTENT_FIELDS, **REASON, **CONVERSATION},
    ),
    Spec(
        name="remove_content",
        title="Propose removing contents",
        annotations=PROPOSE,
        handler=remove_content,
        description="Propose taking an item out of the tank. It stays in the records with the date it went. "
        "Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("content_id"): NON_EMPTY,
            p.Optional("removed", description="ISO date it came out. Defaults to today"): NON_EMPTY,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="remove_product",
        title="Propose removing a product",
        annotations=PROPOSE,
        handler=remove_product,
        description="Propose that the owner stopped using a product. It stays in the records with the date. "
        "Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("product_id"): NON_EMPTY,
            p.Optional("removed", description="ISO date they stopped. Defaults to today"): NON_EMPTY,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="update_note",
        title="Propose note changes",
        annotations=PROPOSE,
        handler=update_note,
        description="Propose changes to an open question or an assumption. Returns a confirm code; nothing "
        "changes until tankkeeper__apply_change.",
        schema={p.Required("note_id"): NON_EMPTY, **NOTE_FIELDS, **REASON, **CONVERSATION},
    ),
    Spec(
        name="remove_note",
        title="Propose removing a note",
        annotations=PROPOSE,
        handler=remove_note,
        description="Propose removing a note, such as a question that has its answer. The history keeps it. "
        "Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={p.Required("note_id"): NON_EMPTY, **REASON, **CONVERSATION},
    ),
    Spec(
        name="undo_change",
        title="Propose an undo",
        annotations=PROPOSE,
        handler=undo_change,
        description="Propose putting back what an earlier change did, by its history id. Returns a confirm code; "
        "nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("history_id"): NON_EMPTY,
            p.Required("reason", description="Why undo it, in a sentence the owner will read"): NON_EMPTY,
            **CONVERSATION,
        },
    ),
    Spec(
        name="start_batch",
        title="Start a batch",
        annotations=PROPOSE,
        handler=start_batch,
        description="Open a batch in this conversation. Every change tool you call in it afterwards adds to the "
        "one batch, building on its earlier changes, under one confirm code. The code lasts 15 minutes after the "
        "last change and 2 hours at most. If the batch expired, calling this again carries its changes into a "
        "new batch with a new code. Returns the open batch if there is one.",
        schema={
            p.Required("summary", description="What the batch does, in a line the owner will read"): NON_EMPTY,
            p.Required("reason", description="Why, in a sentence the owner will read"): NON_EMPTY,
            p.Required("conversation_id", description="The id from tankkeeper__save_conversation"): NON_EMPTY,
        },
    ),
    Spec(
        name="start_setup",
        title="Start setup",
        annotations=PROPOSE,
        handler=start_setup,
        description="Open the setup draft for a new or empty tank: one with no products, contents, tasks, lights "
        "or decisions (tankkeeper__get_tank shows empty). It is a batch: every change tool you call in this "
        "conversation fills it. still_empty lists what the draft does not have yet.",
        schema={
            p.Optional(
                "reason", default="Set up the tank from the owner's answers", description="Why, for the owner"
            ): NON_EMPTY,
            p.Required("conversation_id", description="The id from tankkeeper__save_conversation"): NON_EMPTY,
        },
    ),
    Spec(
        name="get_batch",
        title="Get the batch",
        annotations=READ,
        handler=get_batch,
        description="The batch waiting in this conversation, with every change and the step that made it, to read "
        "back to the owner before they say yes. Gives the code while the batch is open.",
        schema={**CONVERSATION},
    ),
    Spec(
        name="apply_change",
        title="Apply a change",
        annotations=APPLY,
        handler=apply_change,
        description="Apply a proposal after the owner said yes to it in this conversation. Needs the proposal's "
        "confirm code.",
        schema={p.Required("proposal_id"): NON_EMPTY, p.Required("code"): NON_EMPTY, **CONVERSATION},
    ),
    Spec(
        name="reject_change",
        title="Reject a change",
        annotations=PROPOSE,
        handler=reject_change,
        description="Close a proposal the owner said no to.",
        schema={p.Required("proposal_id"): NON_EMPTY, **CONVERSATION},
    ),
    Spec(
        name="get_plan",
        title="Get the plan",
        annotations=READ,
        handler=get_plan,
        description="Tasks from start to end, by day and slot time, with their state and note, the repeating tasks "
        "and the reminder settings. An occurrence of a repeating task has a series_id, and an id of the series id, @ "
        "and its planned day; a task with such an id and no series_id is a pinned one-off kept from a changed repeat. "
        "A dose task has a dose: product_id, product and amount_ml; product is null when that product was removed. "
        "start defaults to today and end to six days later.",
        schema={
            p.Optional("start", description="ISO date"): NON_EMPTY,
            p.Optional("end", description="ISO date"): NON_EMPTY,
        },
    ),
    Spec(
        name="complete_task",
        title="Complete a task",
        annotations=RECORD,
        handler=complete_task,
        description="Mark a task complete, straight away, with an optional note. The task goes in the log as an event.",
        schema={p.Required("task_id"): NON_EMPTY, p.Optional("note"): str, **CONVERSATION},
    ),
    Spec(
        name="skip_task",
        title="Skip a task",
        annotations=RECORD,
        handler=skip_task,
        description="Mark a task skipped, straight away, with an optional note on why.",
        schema={p.Required("task_id"): NON_EMPTY, p.Optional("note"): str, **CONVERSATION},
    ),
    Spec(
        name="add_task",
        title="Propose a task",
        annotations=PROPOSE,
        handler=add_task,
        description="Propose a task on a day: a to-do with text, or a dose with dose, never both. Completing a dose "
        "logs that product and amount. A to-do's slot defaults to task. Give every_days or weekdays to make it repeat "
        "from the date, with an optional until, and after to follow another repeating task. Returns a confirm code; "
        "nothing changes until tankkeeper__apply_change.",
        schema={
            p.Optional("text", description="What to do, for a to-do"): NON_EMPTY,
            **DOSE,
            p.Optional("date", description="ISO date. Defaults to today. The first day of a repeating task"): NON_EMPTY,
            p.Optional("slot"): p.In(list(Slot)),
            p.Optional("note"): str,
            **REPEAT,
            p.Optional("until", description="ISO date a repeating task ends on. Leave out to repeat with no end"): (
                NON_EMPTY
            ),
            p.Optional("after", description=AFTER): NON_EMPTY,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="update_task",
        title="Propose task changes",
        annotations=PROPOSE,
        handler=update_task,
        description="Propose changes to a task, such as a new day, text, dose or state. A dose task's text comes "
        "from its dose: give a new dose to change its product or amount, which also makes a to-do a dose. For an "
        "occurrence of a repeating "
        "task, scope this changes only that one; scope future changes it and every later one, keeps later pinned "
        "ones, refuses to start on a pinned one, and is the only way to change every_days, weekdays, until or after. "
        "A state or pin is for one occurrence only. The owner pins a task "
        "to fix it in place: leave a pinned task as it is unless the owner asks. Returns a confirm code; nothing "
        "changes until tankkeeper__apply_change.",
        schema={
            p.Required("task_id"): NON_EMPTY,
            **SCOPE,
            p.Optional("text"): NON_EMPTY,
            **DOSE,
            p.Optional("date", description="ISO date. With scope future, the day the changed series starts"): (
                NON_EMPTY
            ),
            p.Optional("slot"): p.In(list(Slot)),
            p.Optional("state"): p.In(list(TaskStatus)),
            p.Optional("note"): str,
            p.Optional("pinned", description="True pins the task, false unpins it"): bool,
            **REPEAT,
            p.Optional("until", description="ISO date the repeating task ends on. Empty to repeat with no end"): str,
            p.Optional("after", description=f"{AFTER}. Empty to follow none"): str,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="remove_task",
        title="Propose removing a task",
        annotations=PROPOSE,
        handler=remove_task,
        description="Propose taking a task out of the plan. For an occurrence of a repeating task, scope this takes "
        "out only that one; scope future ends the repeat the day before, keeping the ones "
        "already done and, as one-off tasks, the pinned ones after it; it refuses from a pinned one. "
        "Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={p.Required("task_id"): NON_EMPTY, **SCOPE, **REASON, **CONVERSATION},
    ),
    Spec(
        name="set_reminders",
        title="Propose reminder settings",
        annotations=PROPOSE,
        handler=set_reminders,
        description="Propose which notify services get reminders and status alerts, and the reminder times, in "
        "HH:MM: task_time for tasks, dose_time for doses and resend_time to send open tasks again. Returns a confirm "
        "code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Optional("notify", description="Notify services for reminders, such as mobile_app_phone"): [NON_EMPTY],
            p.Optional(
                "status_notify",
                description="Notify services that get an alert when the status changes or a proposal is still waiting",
            ): [NON_EMPTY],
            p.Optional("task_time"): NON_EMPTY,
            p.Optional("dose_time"): NON_EMPTY,
            p.Optional("resend_time"): NON_EMPTY,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="get_status",
        title="Get the status",
        annotations=READ,
        handler=get_status,
        description="The status, the worst rule result: on_course, watch or act. Each rule that has the data it "
        "needs gives its level, its reason and what to do. check_in says what the newest water test changed: the "
        "status before and after, each value before and after, and each rule whose level moved, with its reason. "
        "Also the rule limits and whether the tank is cycling. Tap tests never count.",
        schema={},
    ),
    Spec(
        name="set_rules",
        title="Propose rule limits",
        annotations=PROPOSE,
        handler=set_rules,
        description="Propose new limits for the rules. Each Act limit must be at least as strict as its Watch "
        "limit. Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={**RULE_FIELDS, **REASON, **CONVERSATION},
    ),
    Spec(
        name="get_claude",
        title="Get the Claude settings",
        annotations=READ,
        handler=get_claude,
        description="The conversation agent chosen for TankKeeper's Assist agent to pass chat to, the agent it "
        "passes chat to now (chat_agent: the chosen one, or without a choice the only agent other than TankKeeper's "
        "and Home Assistant's own), the AI task entity that writes review comments, what starts a review, whether "
        "reviews get a comment, the daily review time and the daily cap on comments.",
        schema={},
    ),
    Spec(
        name="get_reviews",
        title="Get the reviews",
        annotations=READ,
        handler=get_reviews,
        description="The newest reviews, newest first. Each has what started it (test, task, status, contents, "
        "products, problem or daily), the rules' result, Claude's comment when there is one, a note on why there is "
        "none, and the ids of the plan changes it proposed.",
        schema={**LIMIT},
    ),
    Spec(
        name="set_claude",
        title="Propose Claude settings",
        annotations=PROPOSE,
        handler=set_claude,
        description="Propose new Claude settings. An empty agent, ai_task or daily_time clears it. Review comments "
        "use paid Anthropic API usage, limited by daily_cap. Returns a confirm code; nothing changes until "
        "tankkeeper__apply_change.",
        schema={
            p.Optional("agent", description="The conversation agent to chat with, such as conversation.claude"): p.Any(
                None, str
            ),
            p.Optional("ai_task", description="The AI task entity that writes review comments"): p.Any(None, str),
            p.Optional(
                "review_on", description="What starts a review: test, task, status, contents, products and problem"
            ): [p.In([trigger.value for trigger in EVENT_TRIGGERS])],
            p.Optional("comments", description="Whether reviews get a comment from Claude"): p.Boolean(),
            p.Optional("daily_time", description="A daily review at HH:MM, or empty for none"): p.Any(None, str),
            p.Optional("daily_cap", description="Most review comments in one day"): p.All(
                p.Coerce(int), p.Range(min=0, max=MAX_DAILY_CAP)
            ),
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="get_camera",
        title="Get the camera",
        annotations=READ,
        handler=get_camera,
        description="The camera settings: the camera entity, the daily photo check time (only while a light is on), "
        "whether a test starts a check, whether issues alert the status-alert devices, how many days photos are "
        "kept and the weekdays on which the daily check is a thorough check. Also the latest photo check and the "
        "issues waiting for the owner. photo_url links to the photo for a few minutes; MCP can't return the image "
        "itself.",
        schema={},
    ),
    Spec(
        name="set_camera",
        title="Propose camera settings",
        annotations=PROPOSE,
        handler=set_camera,
        description="Propose new camera settings. An empty camera or check_time clears it. Each photo check uses "
        "paid Anthropic API usage and counts toward the Claude daily cap. Returns a confirm code; nothing changes "
        "until tankkeeper__apply_change.",
        schema={
            p.Optional("camera", description="The camera entity pointed at the tank, such as camera.tank"): p.Any(
                None, str
            ),
            p.Optional("check_time", description="A daily photo check at HH:MM, or empty for none"): p.Any(None, str),
            p.Optional("after_test", description="Whether a test starts a photo check"): p.Boolean(),
            p.Optional("alerts", description="Whether an issue goes to the status-alert devices"): p.Boolean(),
            p.Optional("keep_days", description=f"Days to keep photos, 1 to {MAX_KEEP_DAYS}"): p.Coerce(int),
            p.Optional(
                "check_plants", description="Whether a photo check looks at the health of the plants"
            ): p.Boolean(),
            p.Optional("check_fish", description="Whether a photo check looks at the health of the fish"): p.Boolean(),
            p.Optional(
                "thorough_days",
                description="Weekdays on which the daily check is a thorough check, or empty for none",
            ): [p.In(list(Weekday))],
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="check_now",
        title="Check the tank with the camera",
        annotations=RECORD,
        handler=check_now,
        description="Take a photo now and ask Claude to look at it. The check is stored with what Claude saw and "
        f"whether it is an issue. {EMBED_NOTE} Counts toward the daily cap. Fails with lights_off when every light "
        "is off.",
        schema={**CONVERSATION},
    ),
    Spec(
        name="check_thorough",
        title="Check the tank thoroughly with the camera",
        annotations=RECORD,
        handler=check_thorough,
        description="Take a full-resolution photo now and send Claude the whole frame and overlapping tiles of it at "
        "full resolution, so Claude can find small problems such as spots on a fish or holes in a leaf. It sends up "
        "to 16 images, so it costs more than check_now, and counts once toward the daily cap. The check is stored "
        f"with what Claude saw and an issue goes to the status-alert devices. {EMBED_NOTE} Fails with lights_off "
        "when every light is off.",
        schema={**CONVERSATION},
    ),
    Spec(
        name="check_area",
        title="Look closely at an area of the tank",
        annotations=RECORD,
        handler=check_area,
        description="Take a full-resolution photo now, cut a box from it and ask Claude about that area, such as a "
        "plant, a fish or a patch of algae. Claude sees more detail than in a whole photo. The box is in fractions "
        "of the frame from the top left: x 0.5 and width 0.25 is the third quarter from the left. Choose it on the "
        f"latest photo from get_camera. The check is stored like check_now and never alerts. {EMBED_NOTE} Counts "
        "toward the daily cap. Fails with lights_off when every light is off.",
        schema={
            p.Required("x", description="Left edge, from 0 (left) to below 1"): FRACTION,
            p.Required("y", description="Top edge, from 0 (top) to below 1"): FRACTION,
            p.Required("width", description="Width, above 0; x + width is at most 1"): SIZE,
            p.Required("height", description="Height, above 0; y + height is at most 1"): SIZE,
            p.Optional("question", description="What the owner wants to know about the area"): p.All(
                str, p.Length(min=1, max=MAX_TEXT)
            ),
            **CONVERSATION,
        },
    ),
    Spec(
        name="get_photo",
        title="Get a photo of the tank",
        annotations=RECORD,
        handler=get_photo,
        description="Take a fresh photo when the owner asks how the tank looks, and get what Claude saw in it as "
        f"text, with photo_url to show the photo. {EMBED_NOTE} MCP can't return the image itself. Counts toward the "
        "daily cap.",
        schema={**CONVERSATION},
    ),
    Spec(
        name="list_photos",
        title="List photo checks",
        annotations=READ,
        handler=list_photos,
        description="The photo checks kept, newest first, with what Claude saw. photo_url and embed are null once "
        f"the photo is older than the camera keeps photos. {EMBED_NOTE}",
        schema={**LIMIT},
    ),
    Spec(
        name="get_photo_check",
        title="Get a photo check",
        annotations=READ,
        handler=get_photo_check,
        description="One photo check by its id, with what Claude saw, photo_url and embed, which are null once the "
        f"photo is older than the camera keeps photos. {EMBED_NOTE}",
        schema={p.Required("check_id"): NON_EMPTY},
    ),
    Spec(
        name="dismiss_finding",
        title="Mark a camera finding as not a problem",
        annotations=RECORD,
        handler=dismiss_finding,
        description="Close an issue the camera found as not a problem, when the owner says so. Later photo checks "
        "are told not to raise it again, and its plan changes are rejected.",
        schema={p.Required("check_id"): NON_EMPTY, **CONVERSATION},
    ),
    Spec(
        name="list_decisions",
        title="List decisions",
        annotations=READ,
        handler=list_decisions,
        description="Every decision by number, with its title, date, status and the decision that replaced it.",
        schema={p.Optional("status"): p.In(list(DecisionStatus))},
    ),
    Spec(
        name="get_decision",
        title="Get a decision",
        annotations=READ,
        handler=get_decision,
        description="One decision in full: the decision, why, open points, what replaced it and what it replaced. "
        "Its earlier versions are in tankkeeper__get_history with collection decisions and the four-digit number.",
        schema={p.Required("number"): DECISION_NUMBER},
    ),
    Spec(
        name="set_decision",
        title="Propose a decision change",
        annotations=PROPOSE,
        handler=set_decision,
        description="Propose a decision change. add takes title, decision and why, and optional open points, "
        "date (ISO, defaults to today), status (proposed or accepted) and the numbers it replaces; it gets the "
        "next number. update takes the number and any of title, decision, why, open and date; it keeps the status. "
        "accept takes the "
        "number of a proposed decision. replace takes the number and replaced_by. "
        "The answers to decisions come from the owner. Returns a confirm code; nothing changes until "
        "tankkeeper__apply_change.",
        schema={
            p.Required("action"): p.In(["add", "update", "accept", "replace"]),
            p.Optional("number"): DECISION_NUMBER,
            p.Optional("title"): NON_EMPTY,
            p.Optional("decision", description="What was decided, in Markdown"): NON_EMPTY,
            p.Optional("why", description="Why, with sources, in Markdown"): NON_EMPTY,
            p.Optional("open", description="Open points, one each"): [NON_EMPTY],
            p.Optional("date", description="ISO date"): NON_EMPTY,
            p.Optional("status", default="proposed"): p.In(["proposed", "accepted"]),
            p.Optional("replaces"): [DECISION_NUMBER],
            p.Optional("replaced_by"): DECISION_NUMBER,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="import_decisions",
        title="Propose importing decisions",
        annotations=PROPOSE,
        handler=import_decisions,
        description="Propose adding or updating decisions given in full, such as the owner's decision files. A "
        "replaced decision names the decision that replaced it. Decisions already stored the same are left out. "
        "Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("decisions"): p.All(
                [
                    {
                        p.Required("number"): DECISION_NUMBER,
                        p.Required("title"): NON_EMPTY,
                        p.Required("date", description="ISO date"): NON_EMPTY,
                        p.Required("status"): p.In(list(DecisionStatus)),
                        p.Required("decision"): NON_EMPTY,
                        p.Required("why"): NON_EMPTY,
                        p.Optional("open"): [NON_EMPTY],
                        p.Optional("replaced_by"): p.Any(None, DECISION_NUMBER),
                    }
                ],
                p.Length(min=1, max=500),
            ),
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="import_log",
        title="Propose importing a log",
        annotations=PROPOSE,
        handler=import_log,
        description="Propose adding the owner's earlier log, one entry per day as in their notes. Each dose and "
        "each test becomes a log record; tasks, water_litres and water_change_percent become an event. time is "
        "local and defaults to 12:00. A product not in tankkeeper__list_products is kept by name. Records "
        "already in the log are left out. Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("entries"): p.All(
                [
                    {
                        p.Required("date", description="ISO date"): NON_EMPTY,
                        p.Optional("time", default="12:00", description="HH:MM, local"): p.Match(
                            r"^([01][0-9]|2[0-3]):[0-5][0-9]$"
                        ),
                        p.Optional("tasks"): [NON_EMPTY],
                        p.Optional("doses"): [{p.Required("product"): NON_EMPTY, p.Required("ml"): NOT_NEGATIVE}],
                        p.Optional("tests"): p.All(
                            {p.Optional(name): NOT_NEGATIVE for name in TEST_VALUES} | {p.Optional("ph"): PH},
                            p.Length(min=1),
                        ),
                        p.Optional("source", default="tank"): p.In(["tank", "tap"]),
                        p.Optional("water_litres"): NOT_NEGATIVE,
                        p.Optional("water_change_percent"): p.All(p.Coerce(float), p.Range(min=0, max=100)),
                        p.Optional("why"): NON_EMPTY,
                        p.Optional("notes"): NON_EMPTY,
                    }
                ],
                p.Length(min=1, max=2000),
            ),
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="import_plan",
        title="Propose importing a plan",
        annotations=PROPOSE,
        handler=import_plan,
        description="Propose importing tasks from another calendar entity, such as calendar.fish_tank. Titles "
        "that start Complete: or Skip: keep that state, a 📌 pins the task, and a title that lists tasks "
        "split on comma and space makes one task each. Every task comes in as a to-do: give a dose its product and "
        "amount with tankkeeper__update_task. "
        "Tasks already in the plan are left out. start defaults to a week ago and end to 30 "
        "days ahead. Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("calendar"): NON_EMPTY,
            p.Optional("start", description="ISO date"): NON_EMPTY,
            p.Optional("end", description="ISO date"): NON_EMPTY,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="get_light",
        title="Get the lights",
        annotations=READ,
        handler=get_light,
        description="Each light with its schedule as its helpers hold it, the schedule TankKeeper keeps, today's "
        "schedule after any one-day change, its automation and helpers, its state, its problems in words, the "
        "changes to it with their reasons, the on/off log, the changes missed or made late, and when it was on, for "
        "the last days (default 7). Also the next change and today's dose time.",
        schema={
            p.Optional("light_id"): NON_EMPTY,
            p.Optional("days", default=7): p.All(int, p.Range(min=1, max=30)),
        },
    ),
    Spec(
        name="set_light",
        title="Propose a light change",
        annotations=PROPOSE,
        handler=set_light,
        description="Propose a light whose schedule TankKeeper sets in helpers that a Home Assistant automation "
        "reads: add one, update or remove it, or make a one_day change that the helpers hold on that day only, or "
        "cancel_one_day. add needs entity_id (a light or switch entity), model, on, off, automation (the "
        "automation.* that runs the light), on_helper and off_helper (input_datetime helpers with a time only). A "
        "dimmable or colour light needs a light entity and can have brightness_pct, which needs brightness_helper, "
        "and ramp_minutes, which needs ramp_helper (input_number helpers). TankKeeper sets no colour. Times are "
        "HH:MM, and the light turns off after it turns on on the same day. A light without helpers needs them: "
        "update it with them. Doses are due when the first light turns on. No tool switches the light directly. "
        "Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("action"): p.In(LIGHT_ACTIONS),
            p.Optional("light_id", description="The light to change. Not for add"): NON_EMPTY,
            p.Optional("entity_id"): NON_EMPTY,
            p.Optional("model", description="The light's make and model"): NON_EMPTY,
            p.Optional("control"): p.In(list(Control)),
            p.Optional("on", description="HH:MM"): NON_EMPTY,
            p.Optional("off", description="HH:MM"): NON_EMPTY,
            p.Optional(
                "brightness_pct", description="1 to 100, or null to leave the brightness helper as it is"
            ): p.Maybe(int),
            p.Optional("ramp_minutes", description="Minutes to fade in at on and out at off"): p.All(
                int, p.Range(min=0)
            ),
            p.Optional("automation", description="The automation.* entity that runs the light"): NON_EMPTY,
            p.Optional("on_helper", description="The input_datetime that holds the on time"): NON_EMPTY,
            p.Optional("off_helper", description="The input_datetime that holds the off time"): NON_EMPTY,
            p.Optional("brightness_helper", description="The input_number for brightness, or null for none"): p.Maybe(
                NON_EMPTY
            ),
            p.Optional(
                "ramp_helper", description="The input_number for the ramp in minutes, or null for none"
            ): p.Maybe(NON_EMPTY),
            p.Optional("date", description="ISO date of a one_day change. Defaults to today"): NON_EMPTY,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="get_filter",
        title="Get the filters",
        annotations=READ,
        handler=get_filter,
        description="The tank's filters, their media and fittings, and each care item: inspect and service for "
        "the filter, clean and replace for a medium, clean for a fitting (spray bar, intake, hoses). Each item "
        "has the day it was last done, due_on (watch), late_on (act) and due: ok, due, late or held "
        "(biological media is not cleaned while the tank cycles).",
        schema={p.Optional("filter_id", description="One filter. Defaults to every filter"): NON_EMPTY},
    ),
    Spec(
        name="set_filter",
        title="Propose a filter change",
        annotations=PROPOSE,
        handler=set_filter,
        description="Propose adding, updating or removing a filter. A tank has zero to many filters. add needs "
        "name and type. Each care trigger is an interval: watch_days after it was last done it is due, act_days "
        "after it is late; null means never. Put the maker's advice in the interval's note. media and fittings each "
        "replace the whole list: give each one's id to keep it. A canister's fittings are often a spray bar or "
        "outlet and an intake strainer. Dates count from set_up until care is recorded. Returns a "
        "confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("action"): p.In(FILTER_ACTIONS),
            p.Optional("filter_id", description="The filter to change. Not for add"): NON_EMPTY,
            **FILTER_FIELDS,
            **REASON,
            **CONVERSATION,
        },
    ),
    Spec(
        name="record_filter_check",
        title="Record a filter check",
        annotations=RECORD,
        handler=record_filter_check,
        description="Record what the owner did to a filter, straight away: inspect or service the filter "
        "(no media_id), clean or replace a medium (with its media_id), clean a fitting (with its fitting_id), "
        "and how the flow looked. It moves the dates the care is next due and adds a log entry.",
        schema={
            p.Required("filter_id"): NON_EMPTY,
            p.Optional("done", default=list): [
                {
                    p.Required("care"): p.In(list(Care)),
                    p.Optional("media_id"): p.Maybe(NON_EMPTY),
                    p.Optional("fitting_id"): p.Maybe(NON_EMPTY),
                }
            ],
            p.Optional("flow"): p.In(list(Flow)),
            p.Optional("time", description="ISO time of the check. Defaults to now"): NON_EMPTY,
            p.Optional("notes"): str,
            **CONVERSATION,
        },
    ),
    Spec(
        name="get_feeding",
        title="Get feeding",
        annotations=READ,
        handler=get_feeding,
        description="Whether feeding reminders are on, the meals (each a number of minutes from the light turning "
        "on or off), the fast days, today's meals with what was recorded, and the signs of too much food: how fast "
        "nitrate rose since the last water change and how many meals had food left in 7 days.",
        schema={},
    ),
    Spec(
        name="set_feeding",
        title="Propose feeding settings",
        annotations=PROPOSE,
        handler=set_feeding,
        description="Propose feeding settings: turn the reminders on when fish arrive and off when there are none, "
        "change the meals, fast days or the limits that say to feed less. Meals replace the list. Returns a confirm "
        "code; nothing changes until tankkeeper__apply_change.",
        schema={**FEEDING_FIELDS, **REASON, **CONVERSATION},
    ),
    Spec(
        name="record_feed",
        title="Record a meal",
        annotations=RECORD,
        handler=record_feed,
        description="Record straight away whether the fish ate a meal, left food, or the meal was skipped. Meal "
        "numbers come from tankkeeper__get_feeding. Recording a meal again replaces the answer.",
        schema={
            p.Required("meal"): p.All(int, p.Range(min=0, max=MAX_MEALS - 1)),
            p.Required("outcome"): p.In(list(Outcome)),
            p.Optional("date", description="ISO date of the meal. Defaults to today"): NON_EMPTY,
            p.Optional("notes"): str,
            **CONVERSATION,
        },
    ),
    Spec(
        name="list_away",
        title="List away periods",
        annotations=READ,
        handler=list_away,
        description="Every away period, the days nobody is home, with the last day home, the first day back and "
        "the tasks it changed with the day each was on before and after, and the one today falls in. Read it before "
        "planning or changing tasks.",
        schema={},
    ),
    Spec(
        name="set_away",
        title="Propose an away period",
        annotations=PROPOSE,
        handler=set_away,
        description="Propose adding, changing or removing an away period. start and end are the first and last days "
        "away. Adding one moves every open task in it: a dose to the nearer of the last day home and the first day "
        "back, at its normal amount and never twice on one day; a test is skipped; anything else goes to the first "
        "day back. prep tasks go on the last day home and catch_up tasks on the first day back; take them from the "
        "decisions. Changing one puts its tasks back and plans again, keeping its prep and catch_up unless given; "
        "removing one puts them back. Days before today stay as they are. A period that overlaps another is "
        "refused: change that one. With preview, it only returns the period it would store, with its changes. "
        "Returns a confirm code; nothing changes until tankkeeper__apply_change.",
        schema={
            p.Required("action"): p.In(["add", "update", "remove"]),
            p.Optional("away_id", description="The away period to change or remove"): NON_EMPTY,
            p.Optional("start", description="ISO date of the first day away"): NON_EMPTY,
            p.Optional("end", description="ISO date of the last day away"): NON_EMPTY,
            p.Optional("note", description="Such as who visits, if anyone"): str,
            p.Optional("prep", description="Tasks for the last day home, such as Bio-CO2 3.6 ml"): [NON_EMPTY],
            p.Optional("catch_up", description="Tasks for the first day back, such as Full test"): [NON_EMPTY],
            p.Optional("preview", description="Only say what would change; nothing is proposed"): bool,
            **REASON,
            **CONVERSATION,
        },
    ),
)
