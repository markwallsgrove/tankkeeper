"""Reviews run after tests, finished tasks, status changes and once a day, against a real Home Assistant."""

import asyncio
from typing import cast

from freezegun.api import FrozenDateTimeFactory
from homeassistant.const import STATE_OFF, STATE_UNAVAILABLE
from homeassistant.core import Context, HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.llm import LLMContext
from homeassistant.util.json import JsonObjectType, JsonValueType
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed, async_mock_service

from custom_components.tankkeeper import reviewer
from custom_components.tankkeeper.domain import Collection, Record
from custom_components.tankkeeper.reminders import ACTION_EVENT
from custom_components.tankkeeper.reviewer import (
    API_PROMPT,
    COMMENT,
    DELAY_SECONDS,
    MAX_TOOL_CALLS,
    REVIEW_ACTOR,
    TEST_COMMENT,
    TEST_DELAY_SECONDS,
    UNDO,
    ReviewAPI,
)
from custom_components.tankkeeper.reviews import MAX_COMMENT, MAX_TEST_REVIEW
from custom_components.tankkeeper.service import CHANGED_SINCE, TankkeeperService
from custom_components.tankkeeper.tools import READ, SPECS

from .agents import AI_TASK, Answer, FakeClaude
from .common import PLUG, PLUG_HELPERS, Caller, Devices, add_product, apply, dict_of, list_of, str_of

pytestmark = [pytest.mark.freeze_time("2026-11-26T08:00:00+00:00")]

TABLET = "mobile_app_tablet"
WATCH = (
    "Watch: Ammonia 3 ppm on 26 Nov is above the 2 ppm watch limit. Test again within 2 days. Above 4 ppm, change "
    "water to bring it down."
)

LIGHT: dict[str, JsonValueType] = {
    "entity_id": PLUG,
    "model": "LED 10120",
    "on": "12:00",
    "off": "20:00",
    **PLUG_HELPERS,
}


@pytest.fixture
async def tablet(hass: HomeAssistant, call: Caller) -> list[ServiceCall]:
    """Status alerts and reviews go to the tablet."""
    calls = async_mock_service(hass, "notify", TABLET)
    await apply(call, await call.ok("set_reminders", status_notify=[TABLET], reason="Devices"))
    return calls


async def _wait(hass: HomeAssistant, freezer: FrozenDateTimeFactory, seconds: float) -> None:
    freezer.tick(seconds)
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)


async def _at(hass: HomeAssistant, freezer: FrozenDateTimeFactory, moment: str) -> None:
    freezer.move_to(moment)
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)


async def _reviews(call: Caller, **args: JsonValueType) -> list[JsonObjectType]:
    return [dict_of(item) for item in list_of((await call.ok("get_reviews", **args))["reviews"])]


async def _set_claude(call: Caller, **args: JsonValueType) -> None:
    await apply(call, await call.ok("set_claude", reason="Reviews", **args))


def _undo_sent(calls: list[ServiceCall]) -> list[str]:
    return [str(item.data["message"]) for item in calls if str(item.data["message"]).startswith("Undid")]


def _reviews_sent(calls: list[ServiceCall]) -> list[dict[str, object]]:
    return [dict(item.data) for item in calls if "url" in dict_of(item.data["data"])]


async def test_a_test_starts_a_review_after_a_short_wait(
    hass: HomeAssistant, call: Caller, tablet: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    recorded = await call.ok("record_test", values={"ammonia": 3})
    await _wait(hass, freezer, TEST_DELAY_SECONDS - 1)
    assert await _reviews(call) == []

    await _wait(hass, freezer, 1)

    [review] = await _reviews(call)
    assert review == {
        "id": review["id"],
        "time": "2026-11-26T08:00:05+00:00",
        "triggers": ["test", "status"],
        "level": "watch",
        "result": WATCH,
        "asked": False,
        "comment": None,
        "note": None,
        "proposal_ids": [],
        "applied_ids": [],
        "test_id": recorded["record_id"],
    }
    assert _reviews_sent(tablet) == [
        {
            "title": "Nano: Watch",
            "message": WATCH,
            "data": {
                "tag": "tankkeeper-status",
                "url": "/tankkeeper",
                "clickAction": "/tankkeeper",
                "actions": [{"action": "URI", "title": "Discuss", "uri": f"/tankkeeper?review={review['id']}"}],
            },
        }
    ]


async def test_events_close_together_give_one_review(
    hass: HomeAssistant, call: Caller, tablet: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await call.ok("record_test", values={"ammonia": 0})
    await _wait(hass, freezer, TEST_DELAY_SECONDS - 1)
    await call.ok("record_test", values={"ammonia": 1})
    await _wait(hass, freezer, TEST_DELAY_SECONDS - 1)
    assert await _reviews(call) == []

    await _wait(hass, freezer, 1)

    [review] = await _reviews(call)
    assert review["triggers"] == ["test"]
    assert review["result"] == "On course. Every rule is inside its limits."


async def test_other_events_wait_the_longer_delay(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    await call.ok("add_content", type="plant", name="Moss", count=1)
    await _wait(hass, freezer, DELAY_SECONDS - 1)
    assert await _reviews(call) == []

    await _wait(hass, freezer, 1)

    [review] = await _reviews(call)
    assert (review["triggers"], review["test_id"]) == (["contents"], None)


async def test_a_finished_task_starts_a_review_but_a_new_task_does_not(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, review_on=["task"])
    proposal = await call.ok("add_task", text="Top up", date="2026-11-26", reason="Plan")
    task_id = str_of(dict_of(list_of(proposal["changes"])[0])["record_id"])
    await apply(call, proposal)
    await _wait(hass, freezer, DELAY_SECONDS)
    assert await _reviews(call) == []

    await call.ok("skip_task", task_id=task_id)
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert review["triggers"] == ["task"]


async def test_only_the_chosen_events_start_a_review(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, review_on=["status"])
    await call.ok("record_test", values={"ammonia": 1})
    await _wait(hass, freezer, DELAY_SECONDS)
    assert await _reviews(call) == []

    await apply(call, await call.ok("set_rules", nitrogen_watch=0.5, reason="Stricter"))
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert review["triggers"] == ["status"]
    assert review["level"] == "watch"


async def test_a_content_or_product_change_starts_a_review(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, review_on=["contents", "products"])
    content = await call.ok("add_content", type="plant", name="Java fern", count=2)
    await apply(call, await call.ok("add_product", name="Plants Green", reason="New fertiliser"))
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert review["triggers"] == ["contents", "products"]

    await apply(call, await call.ok("remove_content", content_id=str_of(content["record_id"]), reason="It died"))
    await _wait(hass, freezer, DELAY_SECONDS)

    assert [review["triggers"] for review in await _reviews(call)] == [["contents"], ["contents", "products"]]


async def test_a_light_problem_starts_a_review_once(
    hass: HomeAssistant, call: Caller, plugs: Devices, freezer: FrozenDateTimeFactory
) -> None:
    plugs.add(PLUG)
    await apply(call, await call.ok("set_light", action="add", reason="The tank light", **LIGHT))
    await _set_claude(call, review_on=["problem"])
    await _wait(hass, freezer, DELAY_SECONDS)
    assert await _reviews(call) == []

    plugs.add(PLUG, STATE_UNAVAILABLE)
    await _wait(hass, freezer, DELAY_SECONDS)
    plugs.add(PLUG, STATE_OFF)
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert review["triggers"] == ["problem"]


async def test_the_daily_review_runs_at_its_time_and_follows_changes(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, daily_time="09:00", review_on=[])
    await _at(hass, freezer, "2026-11-26T09:00:00+00:00")
    [review] = await _reviews(call)
    assert review["triggers"] == ["daily"]

    await _set_claude(call, daily_time="10:00")
    await _at(hass, freezer, "2026-11-26T10:00:00+00:00")
    assert len(await _reviews(call)) == 2
    await _at(hass, freezer, "2026-11-27T09:00:00+00:00")
    assert len(await _reviews(call)) == 2

    await _set_claude(call, daily_time="")
    await _at(hass, freezer, "2026-11-27T10:00:00+00:00")
    assert len(await _reviews(call)) == 2


async def test_claude_comments_on_a_review_when_turned_on(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, tablet: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)

    await call.ok("record_test", values={"ammonia": 3})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert (review["asked"], review["comment"], review["note"]) == (True, "The cycle has started.", None)
    [task] = claude.ai_task.tasks
    assert task.structure is TEST_COMMENT
    assert task.instructions.startswith("Review the fish tank Nano after: a test, a status change.")
    assert f"The rules say: {WATCH}" in task.instructions
    assert API_PROMPT in claude.ai_task.prompts[0]
    assert _reviews_sent(tablet)[0]["message"] == f"{WATCH}\nClaude: The cycle has started."


async def _tests(call: Caller) -> list[JsonObjectType]:
    return [dict_of(item) for item in list_of((await call.ok("get_log", kind="test"))["entries"])]


async def test_claude_writes_up_the_newest_test_that_started_the_review(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    write_up = "Ammonia rose since the last test. Assumption: the Bio Boost dose fed it."
    claude.ai_task.answers.append(Answer(data={"comment": "The cycle has started.", "test_review": f"  {write_up} "}))
    await call.ok("record_test", time="2026-11-25T08:00:00+00:00", values={"ammonia": 1})
    await call.ok("record_test", values={"ammonia": 3, "nitrite": 0.5})

    await _wait(hass, freezer, DELAY_SECONDS)

    newest, older = await _tests(call)
    assert newest["review"] == write_up
    assert "review" not in older
    [task] = claude.ai_task.tasks
    assert task.structure is TEST_COMMENT
    assert "Then review the test from 2026-11-26T08:00:00+00:00 (tank water): ammonia 3.0, nitrite 0.5." in (
        task.instructions
    )


async def test_a_written_up_test_can_still_be_undone(
    hass: HomeAssistant,
    call: Caller,
    claude: FakeClaude,
    loaded_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
) -> None:
    service: TankkeeperService = loaded_entry.runtime_data
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(Answer(data={"comment": "Fine.", "test_review": "Ammonia is high."}))
    recorded = await call.ok("record_test", values={"ammonia": 3})
    await _wait(hass, freezer, DELAY_SECONDS)
    assert service.applied_today() == 0

    await apply(call, await call.ok("undo_change", history_id=recorded["history_id"], reason="Typo"))

    assert await _tests(call) == []


async def test_a_back_dated_test_gets_its_own_write_up(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(Answer(data={"comment": "Fine.", "test_review": "Today's test."}))
    claude.ai_task.answers.append(Answer(data={"comment": "Fine.", "test_review": "Yesterday's test."}))
    await call.ok("record_test", values={"ammonia": 1})
    await _wait(hass, freezer, DELAY_SECONDS)

    await call.ok("record_test", time="2026-11-25T08:00:00+00:00", values={"ammonia": 0.5})
    await _wait(hass, freezer, DELAY_SECONDS)

    newest, older = await _tests(call)
    assert (newest["review"], older["review"]) == ("Today's test.", "Yesterday's test.")


async def test_the_newest_test_is_found_by_its_time_not_its_text(loaded_entry: MockConfigEntry) -> None:
    service: TankkeeperService = loaded_entry.runtime_data
    tests: dict[str, Record] = {
        "first": {"kind": "test", "time": "2026-11-26T08:00:00+01:00", "source": "tank", "values": {"ammonia": 1}},
        "second": {"kind": "test", "time": "2026-11-26T07:30:00+00:00", "source": "tank", "values": {"ammonia": 2}},
    }
    await service.async_set(
        [(Collection.LOG, test_id, test) for test_id, test in tests.items()], REVIEW_ACTOR, "Imported"
    )

    assert service.newest_test(["first", "second", "gone"]) == ("second", tests["second"])


async def test_a_review_without_a_test_asks_for_no_write_up(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True, daily_time="09:00", review_on=["task"])
    await call.ok("record_test", values={"ammonia": 0})

    await _at(hass, freezer, "2026-11-26T09:00:00+00:00")

    [task] = claude.ai_task.tasks
    assert task.structure is COMMENT
    assert "test_review" not in task.instructions
    [test] = await _tests(call)
    assert "review" not in test


@pytest.mark.parametrize("data", [{"comment": "Fine."}, {"comment": "Fine.", "test_review": "  "}])
async def test_an_answer_without_a_write_up_leaves_the_test_as_it_was(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory, data: object
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(Answer(data=data))
    await call.ok("record_test", values={"ammonia": 0})

    await _wait(hass, freezer, DELAY_SECONDS)

    [test] = await _tests(call)
    assert "review" not in test
    [review] = await _reviews(call)
    assert review["comment"] == "Fine."


async def test_a_long_write_up_is_cut(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(Answer(data={"comment": "Fine.", "test_review": "a" * (MAX_TEST_REVIEW + 10)}))
    await call.ok("record_test", values={"ammonia": 0})

    await _wait(hass, freezer, DELAY_SECONDS)

    [test] = await _tests(call)
    assert test["review"] == "a" * MAX_TEST_REVIEW


async def test_a_test_removed_during_the_review_gets_no_write_up(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, loaded_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    service: TankkeeperService = loaded_entry.runtime_data
    await call.ok("record_test", values={"ammonia": 0})
    [test] = await _tests(call)
    await service.async_set(((Collection.LOG, str_of(test["id"]), None),), REVIEW_ACTOR, "Removed")

    assert not await service.async_review_test(str_of(test["id"]), test["values"], "Fine.")
    assert await _tests(call) == []


async def test_a_test_changed_during_the_review_gets_no_write_up(call: Caller, loaded_entry: MockConfigEntry) -> None:
    service: TankkeeperService = loaded_entry.runtime_data
    await call.ok("record_test", values={"ammonia": 3})
    [test] = await _tests(call)
    fixed: Record = {**test, "values": {"ammonia": 0.3}}
    del fixed["id"]
    await service.async_set(((Collection.LOG, str_of(test["id"]), fixed),), REVIEW_ACTOR, "Fixed")

    assert not await service.async_review_test(str_of(test["id"]), test["values"], "Ammonia 3 is high.")
    [test] = await _tests(call)
    assert "review" not in test


def _adds(*tasks: tuple[str, str]) -> Answer:
    tools: list[tuple[str, dict[str, JsonValueType]]] = [("get_status", {})]
    for text, day in tasks:
        tools.append(("add_task", {"text": text, "date": day, "reason": f"{text} is due", "conversation_id": "x"}))
    return Answer(tools=tools)


def _actions(sent: dict[str, object]) -> list[JsonObjectType]:
    return [dict_of(action) for action in list_of(dict_of(cast(JsonValueType, sent["data"]))["actions"])]


async def _plan_texts(call: Caller) -> list[str]:
    plan = await call.ok("get_plan", start="2026-11-26", end="2026-12-31")
    return [str_of(dict_of(task)["text"]) for task in list_of(plan["tasks"])]


async def _undo(hass: HomeAssistant, review_id: object, user_id: str | None = "u1") -> None:
    hass.bus.async_fire(ACTION_EVENT, {"action": f"{UNDO}|{review_id}"}, context=Context(user_id=user_id))
    await hass.async_block_till_done(wait_background_tasks=True)


async def test_a_routine_plan_change_from_a_review_applies_itself(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, tablet: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(_adds(("Test pH", "2026-11-28")))

    await call.ok("record_test", values={"ph": 6.9})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    every = [dict_of(item) for item in list_of((await call.ok("list_proposals", state="all"))["proposals"])]
    [proposal] = [item for item in every if item["source"] == "review"]
    assert (review["proposal_ids"], review["applied_ids"]) == ([], [proposal["proposal_id"]])
    assert (proposal["source"], proposal["state"]) == ("review", "applied")
    assert "Test pH" in await _plan_texts(call)
    history = [dict_of(entry) for entry in list_of((await call.ok("get_history"))["history"])]
    assert proposal["history_id"] in [entry["id"] for entry in history if entry["source"] == "review"]
    [sent] = _reviews_sent(tablet)
    assert str(sent["message"]).endswith("Changed: Add the task Test pH on 2026-11-28. Test pH is due")
    assert _actions(sent)[0] == {"action": f"{UNDO}|{review['id']}", "title": "Undo"}


async def test_a_second_change_to_a_task_a_review_already_changed_waits_for_the_owner(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    proposal = await call.ok("add_task", text="Test pH", date="2026-11-28", reason="Plan")
    task_id = str_of(dict_of(list_of(proposal["changes"])[0])["record_id"])
    await apply(call, proposal)
    claude.ai_task.answers.append(
        Answer(
            tools=[
                ("update_task", {"task_id": task_id, "date": "2026-11-29", "reason": "Later", "conversation_id": "x"}),
                ("update_task", {"task_id": task_id, "date": "2026-11-30", "reason": "Later", "conversation_id": "x"}),
            ]
        )
    )

    await call.ok("record_test", values={"ph": 6.9})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    [waiting] = [dict_of(item) for item in list_of((await call.ok("list_proposals"))["proposals"])]
    assert (len(list_of(review["applied_ids"])), review["proposal_ids"]) == (1, [waiting["proposal_id"]])
    assert waiting["ask_reason"] == CHANGED_SINCE


async def test_a_new_dose_from_a_review_waits_for_the_owner_with_the_reason(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, tablet: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    dose: JsonObjectType = {"product_id": await add_product(call, "Bio-CO2"), "amount_ml": 5}
    add: dict[str, JsonValueType] = {"dose": dose, "date": "2026-11-28", "reason": "CO2 is low", "conversation_id": "x"}
    claude.ai_task.answers.append(Answer(tools=[("get_status", {}), ("add_task", add)]))

    await call.ok("record_test", values={"ph": 6.9})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    [proposal] = [dict_of(item) for item in list_of((await call.ok("list_proposals"))["proposals"])]
    assert (review["proposal_ids"], review["applied_ids"]) == ([proposal["proposal_id"]], [])
    assert (proposal["state"], proposal["ask_reason"]) == ("pending", "Bio-CO2 5 ml is a new dose")
    assert [result.error for result in claude.ai_task.results] == [False, False]
    assert "code" not in str(claude.ai_task.results[1].data)
    [sent] = _reviews_sent(tablet)
    assert str(sent["message"]).endswith("1 plan change waits for you in the panel.")
    assert [action["title"] for action in _actions(sent)] == ["Discuss"]


async def test_undo_puts_back_every_change_a_review_applied(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, tablet: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(_adds(("Test pH", "2026-11-28"), ("Test KH", "2026-11-29")))
    await call.ok("record_test", values={"ph": 6.9})
    await _wait(hass, freezer, DELAY_SECONDS)
    [review] = await _reviews(call)
    tablet.clear()

    await _undo(hass, review["id"])

    plan = await _plan_texts(call)
    assert ("Test pH" in plan, "Test KH" in plan) == (False, False)
    assert _undo_sent(tablet) == ["Undid 2 changes."]
    [latest] = list_of((await call.ok("get_history", limit=1))["history"])
    assert (dict_of(latest)["source"], dict_of(latest)["user_id"]) == ("notification", "u1")


async def test_undo_leaves_a_change_made_since_and_says_so(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, tablet: list[ServiceCall], freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(_adds(("Test pH", "2026-11-28"), ("Test KH", "2026-11-29")))
    await call.ok("record_test", values={"ph": 6.9})
    await _wait(hass, freezer, DELAY_SECONDS)
    [review] = await _reviews(call)
    plan = await call.ok("get_plan", start="2026-11-26", end="2026-12-31")
    [ph] = [dict_of(task) for task in list_of(plan["tasks"]) if dict_of(task)["text"] == "Test pH"]
    await call.ok("complete_task", task_id=ph["id"])
    tablet.clear()

    await _undo(hass, review["id"])

    assert await _plan_texts(call) == ["Test pH"]
    assert _undo_sent(tablet) == ["Undid 1 of 2 changes. The rest changed since: undo them in the panel."]


@pytest.mark.parametrize("target", [("missing", "u1"), (None, None)])
async def test_undo_needs_a_person_and_a_known_review(
    hass: HomeAssistant,
    *,
    call: Caller,
    claude: FakeClaude,
    tablet: list[ServiceCall],
    freezer: FrozenDateTimeFactory,
    target: tuple[str | None, str | None],
) -> None:
    review_id, user_id = target
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(_adds(("Test pH", "2026-11-28")))
    await call.ok("record_test", values={"ph": 6.9})
    await _wait(hass, freezer, DELAY_SECONDS)
    [review] = await _reviews(call)
    tablet.clear()

    await _undo(hass, review_id or review["id"], user_id)

    assert "Test pH" in await _plan_texts(call)
    assert _undo_sent(tablet) == []


async def test_a_review_reads_everything_and_changes_only_the_plan(
    hass: HomeAssistant, loaded_entry: MockConfigEntry
) -> None:
    service: TankkeeperService = loaded_entry.runtime_data
    context = LLMContext(platform="test", context=None, language=None, assistant="ai_task", device_id=None)

    instance = await ReviewAPI(hass, service).async_get_api_instance(context)

    reads = {f"tankkeeper__{spec.name}" for spec in SPECS if spec.annotations is READ}
    plan = {"tankkeeper__add_task", "tankkeeper__update_task", "tankkeeper__remove_task"}
    assert {tool.name for tool in instance.tools} == reads | plan
    assert "tankkeeper__get_reviews" in reads


async def test_the_daily_cap_stops_comments_until_the_next_day(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True, daily_cap=1)
    await call.ok("record_test", values={"nitrate": 10})
    await _wait(hass, freezer, DELAY_SECONDS)

    await call.ok("record_test", values={"nitrate": 15})
    await _wait(hass, freezer, DELAY_SECONDS)

    latest = (await _reviews(call))[0]
    assert (latest["asked"], latest["comment"]) == (False, None)
    assert latest["note"] == "No comment: the daily cap of 1 is reached."
    assert len(claude.ai_task.tasks) == 1

    await _at(hass, freezer, "2026-11-27T08:00:00+00:00")
    await call.ok("record_test", values={"nitrate": 20})
    await _wait(hass, freezer, DELAY_SECONDS)
    assert (await _reviews(call))[0]["comment"] == "The cycle has started."


@pytest.mark.parametrize("error", [HomeAssistantError("Overloaded"), RuntimeError("Overloaded")])
async def test_a_failing_ai_task_entity_is_noted_and_the_review_kept(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory, error: Exception
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.error = error

    await call.ok("record_test", values={"ammonia": 3})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert (review["asked"], review["comment"]) == (True, None)
    assert review["note"] == "Claude could not comment: Overloaded"
    assert review["result"] == WATCH


@pytest.mark.parametrize("data", ["The cycle has started.", {"comment": "  "}, {"comment": 3}, {"other": "x"}])
async def test_an_answer_without_a_comment_is_noted(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory, data: object
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(Answer(data=data))

    await call.ok("record_test", values={"nitrate": 10})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert (review["asked"], review["comment"], review["note"]) == (True, None, "Claude's answer had no comment.")


async def test_a_long_comment_is_trimmed_and_cut(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(Answer(data={"comment": "  " + "a" * (MAX_COMMENT + 10)}))

    await call.ok("record_test", values={"nitrate": 10})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert review["comment"] == "a" * MAX_COMMENT


async def test_comments_need_an_ai_task_entity(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, comments=True)

    await call.ok("record_test", values={"nitrate": 10})
    await _wait(hass, freezer, DELAY_SECONDS)

    [review] = await _reviews(call)
    assert (review["asked"], review["note"]) == (False, None)
    assert claude.ai_task.tasks == []


async def test_a_failing_device_does_not_stop_the_others(
    hass: HomeAssistant, call: Caller, freezer: FrozenDateTimeFactory
) -> None:
    async_mock_service(hass, "notify", "broken", raise_exception=HomeAssistantError("Offline"))
    tablet = async_mock_service(hass, "notify", TABLET)
    await apply(call, await call.ok("set_reminders", status_notify=["broken", TABLET], reason="Devices"))

    await call.ok("record_test", values={"nitrate": 10})
    await _wait(hass, freezer, DELAY_SECONDS)

    assert len(_reviews_sent(tablet)) == 1


async def test_unloading_stops_reviews(
    hass: HomeAssistant,
    call: Caller,
    tablet: list[ServiceCall],
    loaded_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
) -> None:
    await _set_claude(call, daily_time="09:00")
    await call.ok("record_test", values={"nitrate": 10})

    assert await hass.config_entries.async_unload(loaded_entry.entry_id)
    await _at(hass, freezer, "2026-11-26T09:00:00+00:00")

    assert _reviews_sent(tablet) == []


async def test_reviews_are_kept_and_listed_newest_first(
    hass: HomeAssistant, call: Caller, loaded_entry: MockConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    for value in (10, 15, 20):
        await call.ok("record_test", values={"nitrate": value})
        await _wait(hass, freezer, DELAY_SECONDS)
    times = [str_of(review["time"]) for review in await _reviews(call)]

    assert await hass.config_entries.async_reload(loaded_entry.entry_id)
    await hass.async_block_till_done()

    assert [review["time"] for review in await _reviews(call, limit=2)] == times[:2]
    assert times == sorted(times, reverse=True)
    assert await call.error("get_reviews", limit=0) == "invalid_input"


async def test_unloading_stops_a_review_that_is_running(
    hass: HomeAssistant,
    *,
    call: Caller,
    claude: FakeClaude,
    tablet: list[ServiceCall],
    loaded_entry: MockConfigEntry,
    freezer: FrozenDateTimeFactory,
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    gate = asyncio.Event()
    claude.ai_task.gate = gate
    await call.ok("record_test", values={"nitrate": 10})
    freezer.tick(DELAY_SECONDS)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert len(claude.ai_task.tasks) == 1

    assert await hass.config_entries.async_unload(loaded_entry.entry_id)
    gate.set()
    await hass.async_block_till_done(wait_background_tasks=True)
    assert await hass.config_entries.async_setup(loaded_entry.entry_id)
    await hass.async_block_till_done()

    assert await _reviews(call) == []
    assert _reviews_sent(tablet) == []


async def test_a_comment_that_takes_too_long_is_noted(
    hass: HomeAssistant,
    call: Caller,
    claude: FakeClaude,
    freezer: FrozenDateTimeFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(reviewer, "COMMENT_TIMEOUT", 1)
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.gate = asyncio.Event()

    await call.ok("record_test", values={"nitrate": 10})
    freezer.tick(DELAY_SECONDS)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert len(claude.ai_task.tasks) == 1
    await _wait(hass, freezer, 1)

    [review] = await _reviews(call)
    assert (review["asked"], review["comment"]) == (True, None)
    assert review["note"] == "Claude took too long to comment."


async def test_a_review_stops_answering_tools_after_the_limit(
    hass: HomeAssistant, call: Caller, claude: FakeClaude, freezer: FrozenDateTimeFactory
) -> None:
    await _set_claude(call, ai_task=AI_TASK, comments=True)
    claude.ai_task.answers.append(Answer(tools=[("get_status", {})] * (MAX_TOOL_CALLS + 2)))

    await call.ok("record_test", values={"nitrate": 10})
    await _wait(hass, freezer, DELAY_SECONDS)

    errors = [result.error for result in claude.ai_task.results]
    assert errors == [False] * MAX_TOOL_CALLS + [True, True]
    assert claude.ai_task.results[-1].data == {
        "error": "too_many_calls",
        "message": f"A review may call at most {MAX_TOOL_CALLS} tools. Write the comment now.",
    }
    assert (await _reviews(call))[0]["comment"] == "The cycle has started."
