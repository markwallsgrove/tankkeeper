import { describe, expect, it } from "vitest";
import { TankkeeperApi } from "../src/api";
import {
  awayAhead,
  awayExtras,
  awayHeadline,
  awayNote,
  awayOn,
  awayRange,
  edgeLabel,
  reviewRows,
} from "../src/away";
import "../src/tk-away-form";
import type { TkAwayForm } from "../src/tk-away-form";
import type { Away, AwayPreview } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

export const trip: Away = {
  id: "a1",
  start: "2026-12-14",
  end: "2026-12-18",
  note: "Nobody visiting",
  last_home: "2026-12-13",
  first_back: "2026-12-19",
  tasks_changed: ["t1", "t2", "t3", "t4"],
  changes: [
    { task_id: "t1", text: "Bio-CO2 3.6 ml", from: "2026-12-15", to: "2026-12-13" },
    { task_id: "t2", text: "Test water", from: "2026-12-16", to: "2026-12-16" },
    { task_id: "t3", text: "Top up to the line", from: null, to: "2026-12-13" },
    { task_id: "t4", text: "Full test", from: null, to: "2026-12-19" },
  ],
};

const preview: AwayPreview = {
  preview: true,
  summary: "Add away 2026-12-14 to 2026-12-18, changing 4 tasks",
  changes: [
    { collection: "away", record_id: "a1", before: null, after: { start: "2026-12-14" } },
    {
      collection: "tasks",
      record_id: "t1",
      before: { date: "2026-12-15", text: "Bio-CO2 3.6 ml", state: "open" },
      after: { date: "2026-12-13", text: "Bio-CO2 3.6 ml", state: "open" },
    },
    {
      collection: "tasks",
      record_id: "t2",
      before: { date: "2026-12-16", text: "Test water", state: "open" },
      after: { date: "2026-12-16", text: "Test water", state: "skip" },
    },
    {
      collection: "tasks",
      record_id: "t4",
      before: null,
      after: { date: "2026-12-19", text: "Full test", state: "open" },
    },
  ],
};

describe("away helpers", () => {
  it("finds the period on a day and the periods not yet over", () => {
    const past = { ...trip, id: "a0", start: "2026-12-01", end: "2026-12-02" };
    expect(awayOn([trip], "2026-12-14")?.id).toBe("a1");
    expect(awayOn([trip], "2026-12-18")?.id).toBe("a1");
    expect(awayOn([trip], "2026-12-19")).toBeUndefined();
    expect(awayAhead([trip, past], "2026-12-08").map((period) => period.id)).toEqual(["a1"]);
  });

  it("names the days away and how far off they are", () => {
    expect(awayRange(trip, "2026-12-08")).toBe("Mon 14 to Fri 18 Dec");
    expect(awayRange({ start: "2026-11-30", end: "2026-12-02" }, "2026-11-26")).toBe(
      "Mon 30 Nov to Wed 2 Dec",
    );
    expect(awayHeadline(trip, "2026-12-08")).toBe("Away in 6 days");
    expect(awayHeadline(trip, "2026-12-13")).toBe("Away tomorrow");
    expect(awayHeadline(trip, "2026-12-15")).toBe("Away, day 2 of 5");
  });

  it("labels the edge days and says why a task is where it is", () => {
    expect(edgeLabel([trip], "2026-12-13")).toBe("Last day home");
    expect(edgeLabel([trip], "2026-12-19")).toBe("First day back");
    expect(edgeLabel([trip], "2026-12-12")).toBeUndefined();
    expect(awayNote([trip], "t1", "2026-12-08")).toBe("Moved from Tue 15 Dec");
    expect(awayNote([trip], "t2", "2026-12-08")).toBeUndefined();
    expect(awayNote([trip], "t3", "2026-12-08")).toBe("Before you go");
    expect(awayNote([trip], "t4", "2026-12-08")).toBe("Catch-up");
    expect(awayNote([trip], "t9", "2026-12-08")).toBeUndefined();
    expect(awayExtras(trip)).toEqual({ prep: ["Top up to the line"], catchUp: ["Full test"] });
  });

  it("sorts a preview's task changes by what happens to them", () => {
    const restored = {
      collection: "tasks",
      record_id: "t5",
      before: { date: "2026-12-16", text: "Trim", state: "skip" },
      after: { date: "2026-12-16", text: "Trim", state: "open" },
    };
    const removed = {
      collection: "tasks",
      record_id: "t6",
      before: { date: "2026-12-13", text: "Top up", state: "open" },
      after: null,
    };
    expect(
      reviewRows([...preview.changes, restored, removed]).map((row) => [row.kind, row.text]),
    ).toEqual([
      ["moved", "Bio-CO2 3.6 ml"],
      ["removed", "Top up"],
      ["skipped", "Test water"],
      ["restored", "Trim"],
      ["added", "Full test"],
    ]);
  });
});

function type(element: TkAwayForm, selector: string, value: string): void {
  const input = find(element, selector) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input"));
}

/** Each row under a review heading, as the texts of its parts. */
function rows(element: TkAwayForm, kind: string): string[][] {
  return findAll(element, `.${kind} li`).map((row) =>
    [...row.querySelectorAll("span")].map((part) => part.textContent.trim()),
  );
}

describe("tk-away-form", () => {
  it("previews a new period, goes back, then saves it", async () => {
    const conn = new FakeConnection().on("set_away", (message) =>
      (message.args as { preview?: boolean }).preview === true ? preview : { applied: true },
    );
    const element = mount<TkAwayForm>("tk-away-form", {
      api: new TankkeeperApi(conn),
      today: "2026-12-08",
    });
    await settle(element);
    type(element, "input[name=start]", "2026-12-14");
    type(element, "input[name=end]", "2026-12-18");
    type(element, "input[name=note]", "Nobody visiting");
    await settle(element);
    expect(text(find(element, ".derived"))).toBe(
      "5 days. Last day home Sun 13 Dec, back Sat 19 Dec.",
    );

    type(element, ".prep input.new", "Top up to the line");
    find(element, ".prep ha-icon-button.add").click();
    await settle(element);
    const catchUp = find(element, ".catch-up input.new") as HTMLInputElement;
    catchUp.value = "Full test";
    catchUp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(element);
    catchUp.value = "Oops";
    catchUp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle(element);
    find(element, ".catch-up li:nth-child(2) ha-icon-button.remove").click();
    await settle(element);

    find(element, "form").dispatchEvent(new Event("submit"));
    await settle(element);
    expect(conn.last("set_away").args).toEqual({
      action: "add",
      start: "2026-12-14",
      end: "2026-12-18",
      note: "Nobody visiting",
      prep: ["Top up to the line"],
      catch_up: ["Full test"],
      preview: true,
    });
    expect(text(element)).toContain("Away Mon 14 to Fri 18 Dec");
    expect(text(element)).toContain("3 tasks change. Nothing is saved until you press Save.");
    expect(rows(element, "moved")).toEqual([["Bio-CO2 3.6 ml", "Tue 15 Dec", "Sun 13 Dec"]]);
    expect(rows(element, "skipped")).toEqual([["Test water", "Wed 16 Dec"]]);
    expect(rows(element, "added")).toEqual([["Full test", "Sat 19 Dec"]]);
    expect(findAll(element, ".removed")).toEqual([]);

    find(element, "button.back").click();
    await settle(element);
    expect((find(element, "input[name=note]") as HTMLInputElement).value).toBe("Nobody visiting");
    find(element, "form").dispatchEvent(new Event("submit"));
    await settle(element);

    let saved = 0;
    element.addEventListener("tk-away-saved", () => (saved += 1));
    find(element, "button.save").click();
    await settle(element);
    expect(conn.last("set_away").args).not.toHaveProperty("preview");
    expect(conn.last("set_away").args).toMatchObject({ action: "add", catch_up: ["Full test"] });
    expect(saved).toBe(1);
  });

  it("changes a period with its tasks filled in, and shows errors", async () => {
    const conn = new FakeConnection().on("set_away", { ...preview, changes: [] });
    const element = mount<TkAwayForm>("tk-away-form", {
      api: new TankkeeperApi(conn),
      today: "2026-12-08",
      period: trip,
    });
    await settle(element);
    expect(text(find(element, ".prep"))).toContain("Top up to the line");
    expect(text(find(element, ".catch-up"))).toContain("Full test");

    find(element, "form").dispatchEvent(new Event("submit"));
    await settle(element);
    expect(conn.last("set_away").args).toMatchObject({ action: "update", away_id: "a1" });
    expect(text(element)).toContain("No tasks change.");

    conn.fail("set_away", "invalid", "Overlaps another away period");
    find(element, "button.save").click();
    await settle(element);
    expect(text(element)).toContain("Overlaps another away period");

    let cancelled = 0;
    find(element, "button.back").click();
    await settle(element);
    element.addEventListener("tk-cancel", () => (cancelled += 1));
    find(element, "button.cancel").click();
    expect(cancelled).toBe(1);
  });
});
