"""The plan and reminder tools end to end, through Home Assistant's LLM API."""

from pathlib import Path

from homeassistant.core import HomeAssistant
from homeassistant.util.json import JsonObjectType
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_mock_service

from .common import Caller, add_dose, add_product, apply, dict_of, list_of, str_of

pytestmark = [pytest.mark.freeze_time("2026-11-26T12:00:00+00:00")]

FISH_TANK = "calendar.fish_tank"


async def _task(call: Caller, text: str = "Water change 25%", **args: str) -> str:
    applied = await apply(call, await call.ok("add_task", text=text, reason="Weekly", **args))
    change = dict_of(list_of(dict_of(applied["history"])["changes"])[0])
    return str_of(change["record_id"])


async def _plan(call: Caller, **args: str) -> list[JsonObjectType]:
    return [dict_of(task) for task in list_of((await call.ok("get_plan", **args))["tasks"])]


async def _product(call: Caller, name: str) -> None:
    await apply(call, await call.ok("add_product", name=name, reason="Fertiliser"))


async def _fish_tank(hass: HomeAssistant, config_dir: Path) -> None:
    (config_dir / ".storage").mkdir()
    hass.config.config_dir = str(config_dir)
    entry = MockConfigEntry(domain="local_calendar", data={"calendar_name": "Fish tank"})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    for day, end, summary, description in (
        ("2026-11-24", "2026-11-25", "Complete: Water change 25%", "Complete: done. Notes: cloudy"),
        ("2026-11-25", "2026-11-26", "Skip: Plants Green 2 ml", ""),
        ("2026-11-26", "2026-11-27", "To do: Bio-CO2 1.5 ml, Trim plants", "Why: growth"),
        ("2026-12-20", "2026-12-21", "To do: Clean filter", ""),
    ):
        await hass.services.async_call(
            "calendar",
            "create_event",
            {"summary": summary, "description": description, "start_date": day, "end_date": end},
            target={"entity_id": FISH_TANK},
            blocking=True,
        )


async def test_get_plan_shows_the_next_week_with_slot_times(call: Caller) -> None:
    product_id = await add_product(call, "Bio-CO2")
    dose = await add_dose(call, product_id, 1.5)
    task = await _task(call, "Trim plants", date="2026-11-27")
    await _task(call, "Clean filter", date="2026-12-03")
    await _task(call, "Old task", date="2026-11-25")

    plan = await call.ok("get_plan")

    assert plan["start"] == "2026-11-26"
    assert plan["end"] == "2026-12-02"
    assert plan["tasks"] == [
        {
            "id": dose,
            "date": "2026-11-26",
            "slot": "dose",
            "time": "12:00",
            "text": "Bio-CO2 1.5 ml",
            "state": "open",
            "note": "",
            "done_at": None,
            "due": None,
            "series_id": None,
            "pinned": False,
            "dose": {"product_id": product_id, "product": "Bio-CO2", "amount_ml": 1.5},
        },
        {
            "id": task,
            "date": "2026-11-27",
            "slot": "task",
            "time": "09:00",
            "text": "Trim plants",
            "state": "open",
            "note": "",
            "done_at": None,
            "due": None,
            "series_id": None,
            "pinned": False,
            "dose": None,
        },
    ]
    assert plan["reminders"] == {
        "notify": [],
        "task_time": "09:00",
        "dose_time": "12:00",
        "resend_time": "21:00",
        "status_notify": [],
    }


async def test_get_plan_takes_a_range(call: Caller) -> None:
    await _task(call, "Old task", date="2026-11-20")
    await _task(call, "Later", date="2026-12-20")

    assert [task["text"] for task in await _plan(call, start="2026-11-01", end="2026-11-30")] == ["Old task"]
    assert await call.error("get_plan", start="2026-12-01", end="2026-11-01") == "invalid_input"
    assert await call.error("get_plan", start="Monday") == "invalid_input"


async def test_add_task_changes_nothing_until_applied(call: Caller) -> None:
    proposal = await call.ok("add_task", text="Trim plants", slot="dose", reason="Overgrown")

    assert proposal["tool"] == "add_task"
    assert proposal["summary"] == "Add the task Trim plants on 2026-11-26"
    assert await _plan(call) == []

    await apply(call, proposal)

    [task] = await _plan(call)
    assert (task["text"], task["slot"], task["state"]) == ("Trim plants", "dose", "open")


async def test_update_task_changes_the_fields_given(call: Caller) -> None:
    task_id = await _task(call)

    await apply(
        call,
        await call.ok(
            "update_task", task_id=task_id, text="Water change 30%", date="2026-11-27", note="Use RO", reason="Bigger"
        ),
    )

    [task] = await _plan(call)
    assert (task["text"], task["date"], task["note"], task["slot"]) == (
        "Water change 30%",
        "2026-11-27",
        "Use RO",
        "task",
    )
    assert await call.error("update_task", task_id=task_id, reason="Nothing") == "nothing_to_change"
    assert await call.error("update_task", task_id="missing", text="X", reason="Gone") == "not_found"


async def test_update_task_can_reopen_a_done_task(call: Caller) -> None:
    task_id = await _task(call)
    await call.ok("skip_task", task_id=task_id)

    await apply(call, await call.ok("update_task", task_id=task_id, state="open", reason="Skipped by mistake"))

    [task] = await _plan(call)
    assert (task["state"], task["done_at"]) == ("open", None)


async def test_update_task_can_mark_a_task_done(call: Caller) -> None:
    task_id = await _task(call)

    await apply(call, await call.ok("update_task", task_id=task_id, state="complete", reason="Did it yesterday"))

    [task] = await _plan(call)
    assert (task["state"], task["done_at"]) == ("complete", "2026-11-26T12:00:00+00:00")
    assert await _log(call) == [_task_event(task_id, "Water change 25%", None)]


async def test_update_task_pins_and_unpins(call: Caller) -> None:
    task_id = await _task(call)

    applied = await apply(
        call, await call.ok("update_task", task_id=task_id, pinned=True, reason="Keep it on this day")
    )

    assert dict_of(applied["history"])["summary"] == "Pin the task Water change 25% on 2026-11-26"

    [task] = await _plan(call)
    assert task["pinned"] is True

    await apply(call, await call.ok("update_task", task_id=task_id, pinned=False, reason="Free to move"))

    [task] = await _plan(call)
    assert task["pinned"] is False


async def test_remove_task(call: Caller) -> None:
    task_id = await _task(call)

    proposal = await call.ok("remove_task", task_id=task_id, reason="Not needed")
    assert proposal["summary"] == "Remove the task Water change 25% on 2026-11-26"
    await apply(call, proposal)

    assert await _plan(call) == []
    assert await call.error("remove_task", task_id=task_id, reason="Twice") == "not_found"


async def test_complete_task_records_straight_away(call: Caller) -> None:
    task_id = await _task(call)

    result = await call.ok("complete_task", task_id=task_id, note="Water was cloudy")

    assert result["recorded"] is True
    [task] = await _plan(call)
    assert (task["state"], task["note"], task["done_at"]) == (
        "complete",
        "Water was cloudy",
        "2026-11-26T12:00:00+00:00",
    )
    assert await call.error("skip_task", task_id=task_id) == "task_not_open"
    history = list_of((await call.ok("get_history", collection="tasks", record_id=task_id))["history"])
    assert [dict_of(entry)["summary"] for entry in history] == [
        "Complete: Water change 25%",
        "Add the task Water change 25% on 2026-11-26",
    ]


async def _log(call: Caller) -> list[JsonObjectType]:
    return [dict_of(entry) for entry in list_of((await call.ok("get_log", kind="all", limit=50))["entries"])]


def _task_event(task_id: str, text: str, notes: str | None) -> JsonObjectType:
    return {
        "id": f"task_{task_id}",
        "kind": "event",
        "time": "2026-11-26T12:00:00+00:00",
        "task_id": task_id,
        "tasks": [text],
        "water_litres": None,
        "water_change_percent": None,
        "why": None,
        "notes": notes,
    }


async def test_complete_task_adds_the_task_to_the_log(call: Caller) -> None:
    task_id = await _task(call)

    result = await call.ok("complete_task", task_id=task_id, note="Water was cloudy")

    assert await _log(call) == [_task_event(task_id, "Water change 25%", "Water was cloudy")]
    [entry] = list_of((await call.ok("get_history", limit=1))["history"])
    assert dict_of(entry)["id"] == result["history_id"]
    changes = list_of(dict_of(entry)["changes"])
    assert sorted(str_of(dict_of(change)["collection"]) for change in changes) == ["log", "tasks"]


async def test_skip_task_records_straight_away(call: Caller) -> None:
    task_id = await _task(call)

    await call.ok("skip_task", task_id=task_id)

    [task] = await _plan(call)
    assert task["state"] == "skip"
    assert await _log(call) == []
    assert await call.error("complete_task", task_id="missing") == "not_found"


async def test_record_test_with_a_task_completes_it_in_the_same_change(call: Caller) -> None:
    task_id = await _task(call, "Full test")

    result = await call.ok("record_test", values={"nitrate": 40}, task_id=task_id)

    [task] = await _plan(call)
    assert (task["state"], task["done_at"]) == ("complete", "2026-11-26T12:00:00+00:00")
    log = await _log(call)
    assert sorted(str_of(entry["kind"]) for entry in log) == ["event", "test"]
    [test] = [entry for entry in log if entry["kind"] == "test"]
    assert (test["id"], test["values"]) == (result["record_id"], {"nitrate": 40})
    [entry] = list_of((await call.ok("get_history", limit=1))["history"])
    assert (dict_of(entry)["id"], dict_of(entry)["summary"]) == (
        result["history_id"],
        "Test (tank); Complete: Full test",
    )


async def test_undoing_a_test_with_a_task_reopens_the_task(call: Caller) -> None:
    task_id = await _task(call, "Full test")
    recorded = await call.ok("record_test", values={"nitrate": 40}, task_id=task_id)

    await apply(call, await call.ok("undo_change", history_id=recorded["history_id"], reason="Mistake"))

    [task] = await _plan(call)
    assert task["state"] == "open"
    assert await _log(call) == []


async def test_record_test_with_a_done_or_missing_task_still_records_the_test(call: Caller) -> None:
    task_id = await _task(call, "Full test")
    await call.ok("skip_task", task_id=task_id)

    await call.ok("record_test", values={"nitrate": 40}, task_id=task_id)
    await call.ok("record_test", values={"nitrate": 20}, task_id="missing")

    [task] = await _plan(call)
    assert task["state"] == "skip"
    tests = [entry["values"] for entry in await _log(call) if entry["kind"] == "test"]
    assert sorted(tests, key=str) == [{"nitrate": 20}, {"nitrate": 40}]


async def test_record_test_only_completes_a_test_task_with_a_tank_test(call: Caller) -> None:
    water_change = await _task(call, "Water change 25%")
    test = await _task(call, "Full test")

    await call.ok("record_test", values={"nitrate": 40}, task_id=water_change)
    await call.ok("record_test", values={"nitrate": 5}, source="tap", task_id=test)

    assert {task["state"] for task in await _plan(call)} == {"open"}
    assert [entry["kind"] for entry in await _log(call)] == ["test", "test"]


async def test_record_dose_with_a_task_completes_it_in_the_same_change(call: Caller) -> None:
    task_id = await add_dose(call, await add_product(call, "Bio-CO2"), 1.5)

    result = await call.ok("record_dose", product="Bio-CO2", amount_ml=1.5, task_id=task_id)

    [task] = await _plan(call)
    assert task["state"] == "complete"
    [dose] = [entry for entry in await _log(call) if entry["kind"] == "dose"]
    assert (dose["id"], dose["amount_ml"]) == (result["record_id"], 1.5)
    [entry] = list_of((await call.ok("get_history", limit=1))["history"])
    assert (dict_of(entry)["id"], dict_of(entry)["summary"]) == (
        result["history_id"],
        "Dose: Bio-CO2; Complete: Bio-CO2 1.5 ml",
    )


async def test_undoing_a_dose_with_a_task_reopens_the_task(call: Caller) -> None:
    task_id = await add_dose(call, await add_product(call, "Bio-CO2"), 1.5)
    recorded = await call.ok("record_dose", product="Bio-CO2", amount_ml=1.5, task_id=task_id)

    await apply(call, await call.ok("undo_change", history_id=recorded["history_id"], reason="Mistake"))

    [task] = await _plan(call)
    assert task["state"] == "open"
    assert await _log(call) == []


async def test_record_dose_only_completes_an_open_dose_task(call: Caller) -> None:
    product_id = await add_product(call, "Bio-CO2")
    water_change = await _task(call, "Water change 25%")
    skipped = await add_dose(call, product_id, 1.5)
    await call.ok("skip_task", task_id=skipped)

    for task_id in (water_change, skipped, "missing"):
        await call.ok("record_dose", product="Bio-CO2", amount_ml=1.5, task_id=task_id)

    assert {task["id"]: task["state"] for task in await _plan(call)} == {water_change: "open", skipped: "skip"}
    assert [entry["kind"] for entry in await _log(call)] == ["dose"] * 3


def _doses(log: list[JsonObjectType]) -> list[tuple[object, object, object]]:
    return [(entry["product"], entry["amount_ml"], entry.get("task_id")) for entry in log if entry["kind"] == "dose"]


async def test_get_plan_gives_each_dose_task_its_product_and_amount(call: Caller) -> None:
    product_id = await add_product(call, "ARKA Bio-CO2")
    await add_dose(call, product_id, 3.6)
    await _task(call, "Easy Green 2 ml", date="2026-11-27")

    assert [(task["text"], task["slot"], task["dose"]) for task in await _plan(call)] == [
        ("ARKA Bio-CO2 3.6 ml", "dose", {"product_id": product_id, "product": "ARKA Bio-CO2", "amount_ml": 3.6}),
        ("Easy Green 2 ml", "task", None),
    ]


async def test_add_task_takes_text_or_a_dose(call: Caller) -> None:
    product_id = await add_product(call, "ARKA Bio-CO2")
    dose: JsonObjectType = {"product_id": product_id, "amount_ml": 3.6}

    assert await call.error("add_task", reason="Plan") == "invalid_input"
    assert await call.error("add_task", text="Bio-CO2", dose=dose, reason="Plan") == "invalid_input"
    assert await call.error("add_task", dose={"product_id": product_id, "amount_ml": 0}, reason="Plan") == (
        "invalid_input"
    )
    assert await call.error("add_task", dose=dose, slot="task", reason="Plan") == "invalid_input"


async def test_add_task_takes_only_a_product_in_use(call: Caller) -> None:
    product_id = await add_product(call, "ARKA Bio-CO2")
    await apply(call, await call.ok("remove_product", product_id=product_id, reason="Used up"))

    for missing in ("missing", product_id):
        assert await call.error("add_task", dose={"product_id": missing, "amount_ml": 1}, reason="Plan") == (
            "invalid_input"
        )


async def test_update_task_changes_a_dose_and_its_text(call: Caller) -> None:
    co2 = await add_product(call, "ARKA Bio-CO2")
    green = await add_product(call, "ARKA Plants Green")
    to_do = await _task(call, "Plants Green 9 ml", slot="task")
    dose = await add_dose(call, co2, 3.6, date="2026-11-27")

    await apply(
        call,
        await call.ok("update_task", task_id=to_do, dose={"product_id": green, "amount_ml": 9}, reason="Explicit"),
    )
    await apply(call, await call.ok("update_task", task_id=dose, note="Morning", reason="Note"))

    assert [(task["text"], task["slot"], task["dose"], task["note"]) for task in await _plan(call)] == [
        ("ARKA Plants Green 9 ml", "dose", {"product_id": green, "product": "ARKA Plants Green", "amount_ml": 9}, ""),
        ("ARKA Bio-CO2 3.6 ml", "dose", {"product_id": co2, "product": "ARKA Bio-CO2", "amount_ml": 3.6}, "Morning"),
    ]
    assert (
        await call.error(
            "update_task", task_id=dose, text="CO2", dose={"product_id": co2, "amount_ml": 1}, reason="Both"
        )
        == "invalid_input"
    )
    assert await call.error("update_task", task_id=dose, text="CO2 4 ml", reason="Text") == "invalid_input"


async def test_completing_a_dose_task_logs_its_dose_in_the_same_change(call: Caller) -> None:
    task_id = await add_dose(call, await add_product(call, "ARKA Bio-CO2"), 3.6)

    result = await call.ok("complete_task", task_id=task_id)

    assert _doses(await _log(call)) == [("ARKA Bio-CO2", 3.6, task_id)]
    [entry] = list_of((await call.ok("get_history", limit=1))["history"])
    assert dict_of(entry)["id"] == result["history_id"]
    changes = list_of(dict_of(entry)["changes"])
    assert sorted(str_of(dict_of(change)["collection"]) for change in changes) == ["log", "log", "tasks"]


async def test_undoing_or_reopening_a_dose_task_takes_its_dose_out_of_the_log(call: Caller) -> None:
    product_id = await add_product(call, "ARKA Bio-CO2")
    undone = await add_dose(call, product_id, 3.6)
    reopened = await add_dose(call, product_id, 3.6, date="2026-11-27")
    completed = await call.ok("complete_task", task_id=undone)
    await call.ok("complete_task", task_id=reopened)

    await apply(call, await call.ok("undo_change", history_id=completed["history_id"], reason="Mistake"))
    await apply(call, await call.ok("update_task", task_id=reopened, state="open", reason="Not done"))

    assert {task["state"] for task in await _plan(call)} == {"open"}
    assert await _log(call) == []


async def test_skipping_a_dose_task_or_completing_a_to_do_logs_no_dose(call: Caller) -> None:
    skipped = await add_dose(call, await add_product(call, "ARKA Bio-CO2"), 3.6)
    to_do = await _task(call, "Easy Green 2 ml")

    await call.ok("skip_task", task_id=skipped)
    await call.ok("complete_task", task_id=to_do)

    assert _doses(await _log(call)) == []


async def test_editing_a_done_dose_task_keeps_one_dose(call: Caller) -> None:
    product_id = await add_product(call, "ARKA Bio-CO2")
    automatic = await add_dose(call, product_id, 3.6)
    by_hand = await add_dose(call, product_id, 3.6, date="2026-11-27")
    await call.ok("complete_task", task_id=automatic)
    await call.ok("record_dose", product="ARKA Bio-CO2", amount_ml=3, task_id=by_hand)

    more: JsonObjectType = {"product_id": product_id, "amount_ml": 4}
    await apply(call, await call.ok("update_task", task_id=automatic, dose=more, reason="More"))
    await apply(call, await call.ok("update_task", task_id=by_hand, note="Syringe", reason="How"))

    assert sorted(_doses(await _log(call)), key=str) == [("ARKA Bio-CO2", 3, None), ("ARKA Bio-CO2", 4.0, automatic)]


async def test_a_done_dose_task_keeps_its_dose_after_the_product_is_removed(call: Caller) -> None:
    product_id = await add_product(call, "ARKA Bio-CO2")
    task_id = await add_dose(call, product_id, 3.6)
    await call.ok("complete_task", task_id=task_id)
    await apply(call, await call.ok("remove_product", product_id=product_id, reason="Used up"))

    await apply(call, await call.ok("update_task", task_id=task_id, note="Last of the bottle", reason="Note"))

    assert _doses(await _log(call)) == [("ARKA Bio-CO2", 3.6, task_id)]
    [task] = await _plan(call)
    assert task["dose"] == {"product_id": product_id, "product": None, "amount_ml": 3.6}


async def test_a_dose_task_of_a_removed_product_does_not_complete(call: Caller) -> None:
    product_id = await add_product(call, "ARKA Bio-CO2")
    task_id = await add_dose(call, product_id, 3.6)
    await apply(call, await call.ok("remove_product", product_id=product_id, reason="Used up"))

    assert await call.error("complete_task", task_id=task_id) == "invalid_input"
    assert [task["state"] for task in await _plan(call)] == ["open"]


async def test_record_dose_completes_a_dose_task_at_the_amount_given(call: Caller) -> None:
    task_id = await add_dose(call, await add_product(call, "AquaCare Bio Boost"), 45)

    await call.ok("record_dose", product="AquaCare Bio Boost", amount_ml=40, task_id=task_id)

    [task] = await _plan(call)
    assert task["state"] == "complete"
    assert _doses(await _log(call)) == [("AquaCare Bio Boost", 40, None)]


async def test_reopening_a_completed_task_takes_it_out_of_the_log(call: Caller) -> None:
    task_id = await _task(call)
    await call.ok("complete_task", task_id=task_id)

    await apply(call, await call.ok("update_task", task_id=task_id, state="open", reason="Not done yet"))

    assert await _log(call) == []


async def test_editing_a_completed_task_updates_its_log_entry(call: Caller) -> None:
    task_id = await _task(call)
    await call.ok("complete_task", task_id=task_id)

    await apply(call, await call.ok("update_task", task_id=task_id, text="Water change 30%", note="RO", reason="More"))

    assert await _log(call) == [_task_event(task_id, "Water change 30%", "RO")]


async def test_undoing_a_completion_takes_it_out_of_the_log(call: Caller) -> None:
    task_id = await _task(call)
    completed = await call.ok("complete_task", task_id=task_id)

    await apply(call, await call.ok("undo_change", history_id=completed["history_id"], reason="Mistake"))

    [task] = await _plan(call)
    assert task["state"] == "open"
    assert await _log(call) == []


async def test_removing_a_completed_task_keeps_its_log_entry(call: Caller) -> None:
    task_id = await _task(call)
    await call.ok("complete_task", task_id=task_id)

    await apply(call, await call.ok("remove_task", task_id=task_id, reason="Tidy the plan"))

    assert await _log(call) == [_task_event(task_id, "Water change 25%", None)]


async def test_set_reminders_is_a_proposal(hass: HomeAssistant, call: Caller) -> None:
    async_mock_service(hass, "notify", "mobile_app_phone")
    async_mock_service(hass, "notify", "mobile_app_tablet")

    proposal = await call.ok(
        "set_reminders",
        notify=["mobile_app_phone", "notify.mobile_app_tablet"],
        dose_time="13:30",
        reason="Light comes on later",
    )

    assert dict_of((await call.ok("get_plan"))["reminders"])["dose_time"] == "12:00"
    await apply(call, proposal)
    assert (await call.ok("get_plan"))["reminders"] == {
        "notify": ["mobile_app_phone", "mobile_app_tablet"],
        "task_time": "09:00",
        "dose_time": "13:30",
        "resend_time": "21:00",
        "status_notify": [],
    }


async def test_set_reminders_checks_services_and_times(hass: HomeAssistant, call: Caller) -> None:
    assert await call.error("set_reminders", notify=["mobile_app_gone"], reason="Phone") == "invalid_input"
    assert await call.error("set_reminders", task_time="25:00", reason="Late") == "invalid_input"
    assert await call.error("set_reminders", resend_time="21:00", reason="Same") == "nothing_to_change"


async def test_import_plan_keeps_complete_and_skip(hass: HomeAssistant, call: Caller, tmp_path: Path) -> None:
    await _fish_tank(hass, tmp_path)

    proposal = await call.ok("import_plan", calendar=FISH_TANK, reason="Move to TankKeeper")

    assert proposal["summary"] == "Import 5 tasks from calendar.fish_tank"
    assert await _plan(call, start="2026-11-01", end="2026-12-31") == []
    await apply(call, proposal)
    plan = await _plan(call, start="2026-11-01", end="2026-12-31")
    assert [(task["date"], task["slot"], task["text"], task["state"], task["note"]) for task in plan] == [
        ("2026-11-24", "task", "Water change 25%", "complete", "Complete: done. Notes: cloudy"),
        ("2026-11-25", "task", "Plants Green 2 ml", "skip", ""),
        ("2026-11-26", "task", "Bio-CO2 1.5 ml", "open", "Why: growth"),
        ("2026-11-26", "task", "Trim plants", "open", "Why: growth"),
        ("2026-12-20", "task", "Clean filter", "open", ""),
    ]
    assert await call.error("import_plan", calendar=FISH_TANK, reason="Again") == "nothing_to_change"


async def test_import_plan_brings_doses_in_as_to_dos(hass: HomeAssistant, call: Caller, tmp_path: Path) -> None:
    await _fish_tank(hass, tmp_path)
    await _product(call, "Bio-CO2")

    await apply(
        call, await call.ok("import_plan", calendar=FISH_TANK, start="2026-11-26", end="2026-12-31", reason="Move")
    )

    plan = await _plan(call, end="2026-12-31")
    assert [(task["text"], task["slot"]) for task in plan] == [
        ("Bio-CO2 1.5 ml", "task"),
        ("Trim plants", "task"),
        ("Clean filter", "task"),
    ]


async def test_import_plan_needs_a_calendar(hass: HomeAssistant, call: Caller) -> None:
    assert await call.error("import_plan", calendar="calendar.missing", reason="Move") == "invalid_input"
    assert await call.error("import_plan", calendar="light.kitchen", reason="Move") == "invalid_input"
    assert (
        await call.error(
            "import_plan", calendar="calendar.tankkeeper", start="2026-12-01", end="2026-11-01", reason="X"
        )
        == "invalid_input"
    )


async def test_import_plan_keeps_the_day_of_all_day_and_timed_events(
    hass: HomeAssistant, call: Caller, tmp_path: Path
) -> None:
    await hass.config.async_set_time_zone("America/Los_Angeles")
    await _fish_tank(hass, tmp_path)
    await hass.services.async_call(
        "calendar",
        "create_event",
        {
            "summary": "To do: Test water",
            "start_date_time": "2026-11-27T23:00:00-08:00",
            "end_date_time": "2026-11-27T23:30:00-08:00",
        },
        target={"entity_id": FISH_TANK},
        blocking=True,
    )

    await apply(call, await call.ok("import_plan", calendar=FISH_TANK, reason="Move"))

    plan = await _plan(call, start="2026-11-01", end="2026-12-31")
    assert [(task["date"], task["text"]) for task in plan] == [
        ("2026-11-24", "Water change 25%"),
        ("2026-11-25", "Plants Green 2 ml"),
        ("2026-11-26", "Bio-CO2 1.5 ml"),
        ("2026-11-26", "Trim plants"),
        ("2026-11-27", "Test water"),
        ("2026-12-20", "Clean filter"),
    ]
