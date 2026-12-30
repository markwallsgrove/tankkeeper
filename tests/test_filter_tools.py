"""get_filter, set_filter and record_filter_check: filters are proposals, and a check is a record."""

from homeassistant.core import HomeAssistant
from homeassistant.helpers import llm
from homeassistant.util.json import JsonObjectType, JsonValueType
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.tankkeeper.const import API_ID
from custom_components.tankkeeper.domain import Collection
from custom_components.tankkeeper.service import TankkeeperService

from .common import Caller, Panel, apply, dict_of, list_of, str_of

pytestmark = [pytest.mark.freeze_time("2026-12-19T08:00:00+00:00")]

WEEKS_4_6: JsonValueType = {"watch_days": 28, "act_days": 42, "note": "Replace every 4-6 weeks"}
EFX: dict[str, JsonValueType] = {
    "name": "AquaManta EFX 400",
    "type": "canister",
    "set_up": "2026-11-21",
    "flow_lph": 1400,
    "service": {"watch_days": 28, "act_days": 42},
    "media": [
        {"name": "Black sponge", "kind": "mechanical", "clean": {"watch_days": 14, "act_days": 28}},
        {"name": "Carbon bag", "kind": "chemical", "replace": WEEKS_4_6},
        {"name": "Ceramic", "kind": "biological", "clean": {"watch_days": 56, "act_days": 84}},
    ],
}


async def _add(call: Caller, **args: JsonValueType) -> str:
    applied = await apply(call, await call.ok("set_filter", action="add", reason="The tank filter", **(EFX | args)))
    return str_of(dict_of(list_of(dict_of(applied["history"])["changes"])[0])["record_id"])


async def _tool_names(hass: HomeAssistant, call: Caller) -> list[str]:
    api = await llm.async_get_api(hass, API_ID, call.context())
    return [tool.name for tool in api.tools]


def _record(entry: MockConfigEntry, filter_id: str) -> JsonObjectType:
    service: TankkeeperService = entry.runtime_data
    return dict(service.records(Collection.FILTERS)[filter_id])


def _care(result: JsonObjectType) -> dict[str, str]:
    [filter_] = list_of(result["filters"])
    return {str_of(dict_of(item)["text"]): str_of(dict_of(item)["due"]) for item in list_of(dict_of(filter_)["care"])}


async def test_filter_tools_are_hidden_until_a_filter_is_set(hass: HomeAssistant, call: Caller) -> None:
    names = await _tool_names(hass, call)
    assert "tankkeeper__get_filter" not in names
    assert "tankkeeper__record_filter_check" not in names
    assert "tankkeeper__set_filter" in names

    await _add(call)

    assert "tankkeeper__get_filter" in await _tool_names(hass, call)


async def test_adding_a_filter_is_a_proposal(call: Caller, loaded_entry: MockConfigEntry) -> None:
    proposal = await call.ok("set_filter", action="add", reason="The tank filter", **EFX)

    assert proposal["summary"] == "Add the filter AquaManta EFX 400"
    service: TankkeeperService = loaded_entry.runtime_data
    assert service.active_filters() == []

    filter_id = await _add(call)

    record = _record(loaded_entry, filter_id)
    assert record["set_up"] == "2026-11-21"
    assert [dict_of(media)["id"] for media in list_of(record["media"])] == ["black_sponge", "carbon_bag", "ceramic"]
    assert dict_of(list_of(record["media"])[1])["replace"] == WEEKS_4_6


async def test_get_filter_shows_when_care_is_due(call: Caller) -> None:
    await _add(call)

    result = await call.ok("get_filter")

    assert result["today"] == "2026-12-19"
    assert result["cycling"] is False
    assert _care(result) == {
        "Clean Black sponge": "late",
        "Service AquaManta EFX 400": "due",
        "Replace Carbon bag": "due",
        "Clean Ceramic": "ok",
    }
    [filter_] = list_of(result["filters"])
    assert len(list_of(dict_of(filter_)["history"])) == 1


async def test_biological_cleaning_is_held_while_cycling(call: Caller) -> None:
    await apply(call, await call.ok("set_tank", stage="cycling", reason="New tank"))
    await _add(call, set_up="2026-09-01")

    assert _care(await call.ok("get_filter"))["Clean Ceramic"] == "held"


async def test_a_check_moves_the_dates_and_goes_in_the_log(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call)

    result = await call.ok(
        "record_filter_check",
        filter_id=filter_id,
        done=[{"care": "clean", "media_id": "black_sponge"}, {"care": "replace", "media_id": "carbon_bag"}],
        flow="weaker",
        notes="Brown water",
    )

    assert result["recorded"] is True
    rules = {str_of(dict_of(rule)["rule"]): dict_of(rule) for rule in list_of(dict_of(result["status"])["rules"])}
    assert rules["filter"]["level"] == "watch"
    care = _care(await call.ok("get_filter", filter_id=filter_id))
    assert care["Clean Black sponge"] == "ok"
    assert care["Replace Carbon bag"] == "ok"
    service: TankkeeperService = loaded_entry.runtime_data
    [entry] = [entry for entry in service.records(Collection.LOG).values() if entry["kind"] == "filter"]
    assert entry["summary"] == "AquaManta EFX 400: Clean Black sponge, Replace Carbon bag, flow weaker"
    assert entry["notes"] == "Brown water"
    assert _record(loaded_entry, filter_id)["flow"] == "weaker"


async def test_a_check_needs_something_done(call: Caller) -> None:
    filter_id = await _add(call)

    assert await call.error("record_filter_check", filter_id=filter_id) == "invalid_input"
    assert (
        await call.error("record_filter_check", filter_id=filter_id, done=[{"care": "clean", "media_id": "nope"}])
        == "invalid_input"
    )
    assert await call.error("record_filter_check", filter_id="nope", flow="normal") == "not_found"


async def test_updating_keeps_media_by_id_and_changes_triggers(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call)
    await call.ok("record_filter_check", filter_id=filter_id, done=[{"care": "clean", "media_id": "black_sponge"}])

    proposal = await call.ok(
        "set_filter",
        action="update",
        filter_id=filter_id,
        reason="Clean the sponge every 3 weeks",
        inspect={"watch_days": 7, "act_days": 10},
        media=[
            {
                "id": "black_sponge",
                "name": "Black sponge",
                "kind": "mechanical",
                "clean": {"watch_days": 21, "act_days": 35},
            },
            {"name": "Wool", "kind": "mechanical", "replace": None},
        ],
    )
    await apply(call, proposal)

    assert proposal["summary"] == "Change the filter AquaManta EFX 400"
    media = [dict_of(item) for item in list_of(_record(loaded_entry, filter_id)["media"])]
    assert [item["id"] for item in media] == ["black_sponge", "wool"]
    assert media[0]["cleaned"] == "2026-12-19"
    assert dict_of(media[0]["clean"])["watch_days"] == 21
    assert dict_of(_record(loaded_entry, filter_id)["inspect"])["act_days"] == 10


async def test_update_refuses_bad_changes(call: Caller) -> None:
    filter_id = await _add(call)

    assert await call.error("set_filter", action="update", reason="r") == "invalid_input"
    assert await call.error("set_filter", action="update", filter_id=filter_id, reason="r") == "nothing_to_change"
    assert (
        await call.error(
            "set_filter",
            action="update",
            filter_id=filter_id,
            reason="r",
            media=[{"id": "nope", "name": "X", "kind": "other"}],
        )
        == "invalid_input"
    )
    assert (
        await call.error(
            "set_filter",
            action="update",
            filter_id=filter_id,
            reason="r",
            service={"watch_days": 30, "act_days": 20},
        )
        == "invalid_input"
    )
    assert await call.error("set_filter", action="add", reason="r", name="X") == "invalid_input"


async def test_update_sets_and_clears_fields(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call)

    await apply(
        call,
        await call.ok(
            "set_filter",
            action="update",
            filter_id=filter_id,
            reason="Fix the details",
            name="EFX 400",
            type="other",
            flow_lph=None,
            service=None,
            serviced="2026-12-01",
            inspected="2026-12-02",
            flow="normal",
            notes="Under the cabinet",
        ),
    )
    record = _record(loaded_entry, filter_id)
    assert record["name"] == "EFX 400"
    assert record["type"] == "other"
    assert record["flow_lph"] is None
    assert record["service"] is None
    assert record["serviced"] == "2026-12-01"
    assert record["inspected"] == "2026-12-02"
    assert record["flow"] == "normal"
    assert record["notes"] == "Under the cabinet"

    await apply(call, await call.ok("set_filter", action="update", filter_id=filter_id, reason="Flow fixed", flow=None))
    assert _record(loaded_entry, filter_id)["flow"] is None


async def test_removing_a_filter(hass: HomeAssistant, call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call)

    proposal = await call.ok("set_filter", action="remove", filter_id=filter_id, reason="Swapped it")
    await apply(call, proposal)

    assert proposal["summary"] == "Remove the filter AquaManta EFX 400"
    assert _record(loaded_entry, filter_id)["removed"] == "2026-12-19"
    assert await call.error("set_filter", action="update", filter_id=filter_id, reason="r", notes="x") == "not_found"
    assert "tankkeeper__get_filter" not in await _tool_names(hass, call)


async def test_the_panel_sets_a_filter_straight_away(
    hass_ws_client: WebSocketGenerator, loaded_entry: MockConfigEntry
) -> None:
    panel = Panel(await hass_ws_client())

    result = await panel.ok("set_filter", action="add", **EFX)

    assert result["applied"] is True
    [filter_] = list_of((await panel.ok("get_filter"))["filters"])
    assert dict_of(filter_)["name"] == "AquaManta EFX 400"


async def _plan(call: Caller) -> dict[str, tuple[str, str]]:
    plan = await call.ok("get_plan", start="2026-12-01", end="2027-01-31")
    return {
        str_of(dict_of(task)["id"]): (str_of(dict_of(task)["text"]), str_of(dict_of(task)["state"]))
        for task in list_of(plan["tasks"])
    }


async def test_care_that_is_due_is_a_task_in_the_plan(call: Caller) -> None:
    filter_id = await _add(call)

    assert await _plan(call) == {
        f"care-{filter_id}-20261205": ("Filter: clean Black sponge", "open"),
        f"care-{filter_id}-20261219": ("Filter: service, replace Carbon bag", "open"),
        f"care-{filter_id}-20270116": ("Filter: clean Ceramic", "open"),
    }


async def test_late_care_shows_on_today_with_the_day_it_was_due(call: Caller) -> None:
    filter_id = await _add(call)

    plan = await call.ok("get_plan", start="2026-12-19", end="2026-12-19")
    days = {
        str_of(dict_of(task)["id"]): (dict_of(task)["date"], dict_of(task)["due"]) for task in list_of(plan["tasks"])
    }

    assert days == {
        f"care-{filter_id}-20261205": ("2026-12-19", "2026-12-05"),
        f"care-{filter_id}-20261219": ("2026-12-19", None),
    }


async def test_a_check_completes_the_care_tasks_it_settles(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call)

    await call.ok(
        "record_filter_check",
        filter_id=filter_id,
        done=[{"care": "clean", "media_id": "black_sponge"}, {"care": "service"}],
        flow="normal",
    )

    plan = await _plan(call)
    assert plan[f"care-{filter_id}-20261205"] == ("Filter: clean Black sponge", "complete")
    assert plan[f"care-{filter_id}-20261219"] == ("Filter: replace Carbon bag", "open")
    service: TankkeeperService = loaded_entry.runtime_data
    [entry] = service.history(Collection.FILTERS, filter_id, 1)
    assert entry.summary.endswith("; Complete: Filter: clean Black sponge")


async def test_completing_a_care_task_records_the_care_without_the_flow(
    call: Caller, loaded_entry: MockConfigEntry
) -> None:
    filter_id = await _add(call)
    task_id = f"care-{filter_id}-20261219"

    await call.ok("complete_task", task_id=task_id, note="Impeller was clean")

    assert (await _plan(call))[task_id][1] == "complete"
    record = _record(loaded_entry, filter_id)
    assert record["serviced"] == "2026-12-19"
    assert record["flow"] is None
    assert dict_of(list_of(record["media"])[1])["replaced"] == "2026-12-19"
    service: TankkeeperService = loaded_entry.runtime_data
    [entry] = [entry for entry in service.records(Collection.LOG).values() if entry["kind"] == "filter"]
    assert entry["notes"] == "Impeller was clean"


async def test_skipping_a_care_task_leaves_the_care_due(call: Caller) -> None:
    filter_id = await _add(call)
    task_id = f"care-{filter_id}-20261219"

    await call.ok("skip_task", task_id=task_id)

    assert (await _plan(call))[task_id][1] == "skip"
    assert _care(await call.ok("get_filter"))["Replace Carbon bag"] == "due"


async def test_a_care_task_comes_from_the_filter_and_cannot_be_removed(call: Caller) -> None:
    filter_id = await _add(call)

    assert await call.error("remove_task", task_id=f"care-{filter_id}-20261219", reason="No") == "invalid_input"
    assert await call.error("complete_task", task_id=f"care-{filter_id}-20261220") == "not_found"


async def test_a_care_task_with_nothing_left_to_record_just_completes(
    call: Caller, loaded_entry: MockConfigEntry
) -> None:
    filter_id = await _add(call)
    early = f"care-{filter_id}-20270116"
    await apply(call, await call.ok("update_task", task_id=early, note="Gently", reason="Reminder"))
    await call.ok("record_filter_check", filter_id=filter_id, done=[{"care": "clean", "media_id": "ceramic"}])

    await call.ok("complete_task", task_id=early)

    service: TankkeeperService = loaded_entry.runtime_data
    assert service.task(early).status.value == "complete"
    assert len([entry for entry in service.records(Collection.LOG).values() if entry["kind"] == "filter"]) == 1


async def test_a_care_task_of_a_removed_filter_just_completes(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call)
    task_id = f"care-{filter_id}-20261219"
    await apply(call, await call.ok("update_task", task_id=task_id, note="Soon", reason="Reminder"))
    await apply(call, await call.ok("set_filter", action="remove", filter_id=filter_id, reason="Swapped it"))

    await call.ok("complete_task", task_id=task_id)

    service: TankkeeperService = loaded_entry.runtime_data
    assert service.task(task_id).status.value == "complete"


async def test_completing_a_care_task_early_records_the_care_today(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call)
    task_id = f"care-{filter_id}-20270116"

    await call.ok("complete_task", task_id=task_id)

    service: TankkeeperService = loaded_entry.runtime_data
    assert service.task(task_id).status.value == "complete"
    assert dict_of(list_of(_record(loaded_entry, filter_id)["media"])[2])["cleaned"] == "2026-12-19"


SPRAY_BAR: JsonValueType = {"name": "Spray bar", "clean": {"watch_days": 28, "act_days": 42}}


async def test_fittings_are_kept_by_id_and_cleaned_at_a_check(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call, fittings=[SPRAY_BAR])
    assert _care(await call.ok("get_filter", filter_id=filter_id))["Clean Spray bar"] == "due"

    await call.ok("record_filter_check", filter_id=filter_id, done=[{"care": "clean", "fitting_id": "spray_bar"}])
    await apply(
        call,
        await call.ok(
            "set_filter",
            action="update",
            filter_id=filter_id,
            reason="Add the intake",
            fittings=[{"id": "spray_bar", "name": "Spray bar"}, {"name": "Intake strainer", "cleaned": "2026-12-01"}],
        ),
    )

    fittings = [dict_of(item) for item in list_of(_record(loaded_entry, filter_id)["fittings"])]
    assert [(item["id"], item["cleaned"]) for item in fittings] == [
        ("spray_bar", "2026-12-19"),
        ("intake_strainer", "2026-12-01"),
    ]
    assert dict_of(fittings[0]["clean"])["act_days"] == 42
    assert fittings[1]["clean"] is None
    service: TankkeeperService = loaded_entry.runtime_data
    [entry] = [entry for entry in service.records(Collection.LOG).values() if entry["kind"] == "filter"]
    assert entry["done"] == [{"care": "clean", "media_id": None, "fitting_id": "spray_bar"}]
    assert entry["summary"] == "AquaManta EFX 400: Clean Spray bar"


async def test_an_unknown_fitting_is_refused(call: Caller) -> None:
    filter_id = await _add(call)

    assert (
        await call.error(
            "set_filter", action="update", filter_id=filter_id, reason="r", fittings=[{"id": "nope", "name": "X"}]
        )
        == "invalid_input"
    )
    assert (
        await call.error("record_filter_check", filter_id=filter_id, done=[{"care": "clean", "fitting_id": "nope"}])
        == "invalid_input"
    )


async def test_completing_a_care_task_cleans_its_fittings(call: Caller, loaded_entry: MockConfigEntry) -> None:
    filter_id = await _add(call, fittings=[SPRAY_BAR])
    task_id = f"care-{filter_id}-20261219"
    assert (await _plan(call))[task_id][0] == "Filter: service, clean Spray bar, replace Carbon bag"

    await call.ok("complete_task", task_id=task_id)

    assert dict_of(list_of(_record(loaded_entry, filter_id)["fittings"])[0])["cleaned"] == "2026-12-19"
