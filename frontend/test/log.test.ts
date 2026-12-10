import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TankkeeperApi } from "../src/api";
import "../src/views/log";
import { LOG_LIMIT, LOG_PHOTOS, doseOf, type TkLog } from "../src/views/log";
import { GALLERY } from "../src/base";
import { DOSE, TEST } from "../src/buttons";
import type { LogEntry, PhotoCheck } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const ENTRIES: LogEntry[] = [
  {
    id: "d1",
    kind: "dose",
    time: "2026-11-28T21:18:00+00:00",
    product: "Bio Boost",
    amount_ml: 45,
    why: "Weekly",
    notes: "After the water change",
  },
  {
    id: "e1",
    kind: "event",
    time: "2026-11-28T21:13:00+00:00",
    tasks: [],
    water_litres: 45,
    water_change_percent: 50,
    why: "pH under 7 twice",
  },
  {
    id: "t1",
    kind: "test",
    time: "2026-11-28T20:25:00+00:00",
    source: "tank",
    values: { ph: 6.5, kh: 2, ammonia: 0.2 },
  },
  {
    id: "t2",
    kind: "test",
    time: "2026-11-28T19:45:00+00:00",
    source: "tap",
    values: { ph: 7, nitrate: 40 },
    why: "Before the water change",
    notes: "Cold tap",
  },
  {
    id: "e2",
    kind: "event",
    time: "2026-11-26T21:00:00+00:00",
    tasks: ["Topped up", "Removed dead leaves"],
    water_litres: 5,
    water_change_percent: null,
  },
  {
    id: "d2",
    kind: "dose",
    time: "2026-11-26T12:17:00+00:00",
    product: "Bio Boost",
    amount_ml: 5,
  },
  {
    id: "d3",
    kind: "dose",
    time: "2026-11-25T12:00:00+00:00",
    product: "Easy Green",
    amount_ml: 1.5,
  },
];

const PHOTO: PhotoCheck = {
  id: "c1",
  time: "2026-11-28T14:00:00+00:00",
  reason: "daily",
  content_type: "image/jpeg",
  asked: true,
  summary: "Healthy plants, no algae",
  issue: false,
  suggestion: null,
  seen: {},
  note: null,
  state: null,
  proposal_ids: [],
  photo_url: "/api/tankkeeper/photo/c1",
  embed: null,
  area: null,
  question: null,
  tiles: 0,
  trend: null,
  trends: {},
  trend_days: 0,
  statuses: {},
};

const PRUNED: PhotoCheck = {
  ...PHOTO,
  id: "c2",
  time: "2026-11-25T14:00:00+00:00",
  reason: "manual",
  photo_url: null,
  issue: true,
  summary: "Algae on the glass",
};

function connection(): FakeConnection {
  return new FakeConnection()
    .on("get_log", { entries: ENTRIES })
    .on("list_photos", { photos: [PHOTO, PRUNED] })
    .on("list_products", { products: [{ id: "p1", name: "Easy Green" }] })
    .on("record_dose", { recorded: true })
    .on("record_test", { recorded: true });
}

function save(element: Element, selector: string, detail: Record<string, unknown>): void {
  find(element, selector).dispatchEvent(
    new CustomEvent("tk-save", { detail, bubbles: true, composed: true }),
  );
}

async function open(conn = connection()): Promise<TkLog> {
  const element = mount<TkLog>("tk-log", { api: new TankkeeperApi(conn, "UTC") });
  await settle(element);
  return element;
}

function rows(element: Element): (string | null)[] {
  return findAll(element, "li[data-entry]").map((row) => row.getAttribute("data-entry"));
}

function cells(element: Element, selector: string): string[][] {
  return findAll(element, `${selector} tbody tr`).map((row) => findAll(row, "td, th").map(text));
}

describe("tk-log", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-29T10:00:00+00:00"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the log and the photos on a rail of days, newest first", async () => {
    const conn = connection();
    const element = await open(conn);
    expect(conn.last("get_log").args).toEqual({ kind: "all", limit: 100 });
    expect(conn.last("list_photos").args).toEqual({ limit: 20 });

    expect(findAll(element, ".day h3").map(text)).toEqual([
      "Yesterday, Sat 28 Nov",
      "Thu 26 Nov",
      "Wed 25 Nov",
    ]);
    expect(rows(element)).toEqual(["d1", "e1", "t1", "t2", "c1", "e2", "d2", "c2", "d3"]);
    expect(findAll(element, "li[data-entry] .time").map(text).slice(0, 5)).toEqual([
      "21:18",
      "21:13",
      "20:25",
      "19:45",
      "14:00",
    ]);
  });

  it("gives each kind its icon and its own words", async () => {
    const element = await open();
    const row = (id: string): Element => find(element, `li[data-entry="${id}"]`);

    expect(find(row("d1"), ".dot").className).toContain("dose");
    expect(find(row("d1"), ".dot path").getAttribute("d")).toBe(DOSE);
    expect(text(find(row("d1"), ".name"))).toBe("Bio Boost");
    expect(text(find(row("d1"), ".amount"))).toBe("45 ml");
    expect(text(find(row("d1"), ".detail"))).toBe("Weekly · After the water change");
    expect(findAll(row("d2"), ".detail")).toHaveLength(0);

    expect(text(find(row("e1"), ".name"))).toBe("Water change");
    expect(text(find(row("e1"), ".amount"))).toBe("50% · 45 l");
    expect(text(find(row("e1"), ".detail"))).toBe("pH under 7 twice");
    expect(text(find(row("e2"), ".name"))).toBe("Topped up. Removed dead leaves");
    expect(text(find(row("e2"), ".amount"))).toBe("5 l");
    expect(find(row("e1"), ".dot path").getAttribute("d")).not.toBe(
      find(row("e2"), ".dot path").getAttribute("d"),
    );

    expect(find(row("t1"), ".dot").className).toContain("test");
    expect(find(row("t1"), ".dot path").getAttribute("d")).toBe(TEST);
    expect(text(find(row("t1"), ".name"))).toBe("Tank test");
    expect(findAll(row("t1"), ".reading").map(text)).toEqual(["NH3 0.2", "pH 6.5", "KH 2"]);
    expect(text(find(row("t2"), ".name"))).toBe("Tap water test");
    expect(find(row("t2"), ".dot path").getAttribute("d")).not.toBe(TEST);
    expect(findAll(row("t2"), ".reading").map(text)).toEqual(["NO3 40", "pH 7"]);
    expect(text(find(row("t2"), ".detail"))).toBe("Before the water change · Cold tap");
  });

  it("names an event with nothing in it", async () => {
    const conn = connection().on("get_log", {
      entries: [{ id: "e3", kind: "event", time: "2026-11-28T09:00:00+00:00" }],
    });
    const element = await open(conn);
    expect(text(find(element, 'li[data-entry="e3"] .name'))).toBe("Event");
    expect(findAll(element, 'li[data-entry="e3"] .amount')).toHaveLength(0);
  });

  it("shows a filter check by what was done, with its notes", async () => {
    const time = "2026-11-28T09:00:00+00:00";
    const conn = connection().on("get_log", {
      entries: [
        {
          id: "f1",
          kind: "filter",
          time,
          filter: "EFX 400",
          summary: "EFX 400: Clean Black sponge, flow weaker",
          notes: "Brown water",
        },
        { id: "f2", kind: "filter", time, filter: "EFX 400" },
        { id: "f3", kind: "filter", time },
      ],
    });
    const element = await open(conn);
    const entry = (id: string): Element => find(element, `li[data-entry="${id}"]`);
    expect(text(find(entry("f1"), ".name"))).toBe("EFX 400: Clean Black sponge, flow weaker");
    expect(text(find(entry("f1"), ".detail"))).toBe("Brown water");
    expect(text(find(entry("f2"), ".name"))).toBe("EFX 400 check");
    expect(text(find(entry("f3"), ".name"))).toBe("Filter check");
  });

  it("shows Claude's review of a test under its readings", async () => {
    const time = "2026-11-28T09:00:00+00:00";
    const conn = connection().on("get_log", {
      entries: [
        { id: "t1", kind: "test", time, values: { ammonia: 0.25 }, review: "Ammonia is falling." },
        { id: "t2", kind: "test", time, values: { ammonia: 1 } },
      ],
    });
    const element = await open(conn);
    const entry = (id: string): Element => find(element, `li[data-entry="${id}"]`);
    expect(text(find(entry("t1"), ".review"))).toBe("Claude's review Ammonia is falling.");
    expect(findAll(entry("t2"), ".review")).toHaveLength(0);
  });

  it("names an event with only water in it", async () => {
    const conn = connection().on("get_log", {
      entries: [{ id: "e4", kind: "event", time: "2026-11-28T09:00:00+00:00", water_litres: 10 }],
    });
    const element = await open(conn);
    expect(text(find(element, 'li[data-entry="e4"] .name'))).toBe("Water");
    expect(text(find(element, 'li[data-entry="e4"] .amount'))).toBe("10 l");
  });

  it("shows only the time both lists cover once one of them is full", async () => {
    const day = (index: number): string =>
      new Date(Date.UTC(2026, 10, 28, 12) - index * 3_600_000).toISOString();
    const full: LogEntry[] = Array.from({ length: LOG_LIMIT }, (_, index) => ({
      id: `d${String(index)}`,
      kind: "dose",
      time: day(index),
      product: "Bio Boost",
      amount_ml: 1,
    }));
    const element = await open(
      connection()
        .on("get_log", { entries: full })
        .on("list_photos", { photos: [{ ...PHOTO, time: day(LOG_LIMIT + 1) }] }),
    );
    expect(rows(element)).not.toContain("c1");
    expect(rows(element)).toHaveLength(LOG_LIMIT);

    const photos = Array.from({ length: LOG_PHOTOS }, (_, index) => ({
      ...PHOTO,
      id: `c${String(index)}`,
      time: day(index),
    }));
    const few = await open(
      connection()
        .on("get_log", {
          entries: [{ ...full[0], id: "old", time: day(LOG_PHOTOS + 1) } as LogEntry],
        })
        .on("list_photos", { photos }),
    );
    expect(rows(few)).not.toContain("old");
    expect(rows(few)).toHaveLength(LOG_PHOTOS);
  });

  it("says the trends cover only the latest entries once the log is full", async () => {
    const full: LogEntry[] = Array.from({ length: LOG_LIMIT }, (_, index) => ({
      id: `d${String(index)}`,
      kind: "dose",
      time: "2026-11-28T12:00:00+00:00",
      product: "Bio Boost",
      amount_ml: 1,
    }));
    const element = await open(connection().on("get_log", { entries: full }));
    find(element, ".views button.trends").click();
    await settle(element);
    expect(text(find(element, ".trends .partial"))).toBe("From the latest 100 entries");

    const short = await open();
    find(short, ".views button.trends").click();
    await settle(short);
    expect(findAll(short, ".trends .partial")).toHaveLength(0);
  });

  it("shows a photo check's photo in place of its icon, and opens the photos", async () => {
    const element = await open();
    const kept = find(element, 'li[data-entry="c1"]');
    expect(find(kept, ".dot img").getAttribute("src")).toBe("/api/tankkeeper/photo/c1");
    expect(text(find(kept, ".name"))).toBe("Daily photo");
    expect(text(find(kept, ".detail"))).toBe("Healthy plants, no algae");
    expect(findAll(kept, ".state")).toHaveLength(0);

    const pruned = find(element, 'li[data-entry="c2"]');
    expect(findAll(pruned, ".dot img")).toHaveLength(0);
    expect(findAll(pruned, ".dot path")).toHaveLength(1);
    expect(text(find(pruned, ".name"))).toBe("Check now photo");
    expect(text(find(pruned, ".state"))).toBe("Issue found");

    const opened: boolean[] = [];
    element.addEventListener(GALLERY, (event) =>
      opened.push((event as CustomEvent<boolean>).detail),
    );
    find(kept, "button.open-photo").click();
    expect(opened).toEqual([true]);
  });

  it("filters by kind with chips, asking only for what it shows", async () => {
    const conn = connection();
    const element = await open(conn);
    expect(findAll(element, ".kinds button").map(text)).toEqual([
      "All",
      "Doses",
      "Tests",
      "Events",
      "Photos",
    ]);
    expect(text(find(element, ".kinds button[aria-pressed=true]"))).toBe("All");

    conn.on("get_log", { entries: ENTRIES.filter((entry) => entry.kind === "test") });
    find(element, ".kinds button.test").click();
    await settle(element);
    expect(conn.last("get_log").args).toEqual({ kind: "test", limit: 100 });
    expect(text(find(element, ".kinds button[aria-pressed=true]"))).toBe("Tests");
    expect(rows(element)).toEqual(["t1", "t2"]);

    const asked = (type: string): number =>
      conn.types().filter((sent) => sent === `tankkeeper/${type}`).length;
    const logs = asked("get_log");
    const photos = asked("list_photos");
    find(element, ".kinds button.photo").click();
    await settle(element);
    expect(asked("get_log")).toBe(logs);
    expect(asked("list_photos")).toBe(photos + 1);
    expect(rows(element)).toEqual(["c1", "c2"]);
  });

  it("says why the log is empty", async () => {
    const conn = connection().on("get_log", { entries: [] }).on("list_photos", { photos: [] });
    const element = await open(conn);
    expect(findAll(element, "ol.rail")).toHaveLength(0);
    expect(text(find(element, ".empty"))).toBe(
      "Nothing recorded yet. Record a dose or a test to start the log.",
    );
  });

  it("shows trends: product totals, a test table and an events table", async () => {
    const element = await open();
    expect(text(find(element, ".views button[aria-pressed=true]"))).toBe("Timeline");
    find(element, ".views button.trends").click();
    await settle(element);
    expect(text(find(element, ".views button[aria-pressed=true]"))).toBe("Trends");
    expect(findAll(element, "ol.rail")).toHaveLength(0);

    expect(cells(element, "table.totals")).toEqual([
      ["Bio Boost", "2", "50 ml", "Sat 28 Nov"],
      ["Easy Green", "1", "1.5 ml", "Wed 25 Nov"],
    ]);

    expect(findAll(element, "table.tests thead th").map(text)).toEqual([
      "Reading",
      "Sat 28 Nov 20:25",
      "Sat 28 Nov 19:45 · Tap",
    ]);
    expect(cells(element, "table.tests")).toEqual([
      ["Ammonia (ppm)", "0.2", "–"],
      ["Nitrate (mg/l)", "–", "40"],
      ["pH", "6.5", "7"],
      ["KH (dKH)", "2", "–"],
    ]);

    expect(cells(element, "table.events")).toEqual([
      ["Sat 28 Nov 21:13", "Water change · 50% · 45 l", "pH under 7 twice"],
      ["Thu 26 Nov 21:00", "Topped up. Removed dead leaves · 5 l", ""],
    ]);

    find(element, ".views button.timeline").click();
    await settle(element);
    expect(findAll(element, "ol.rail")).toHaveLength(1);
  });

  it("leaves out a trends table with nothing in it", async () => {
    const conn = connection().on("get_log", {
      entries: ENTRIES.filter((entry) => entry.kind === "dose"),
    });
    const element = await open(conn);
    find(element, ".views button.trends").click();
    await settle(element);
    expect(findAll(element, "table.totals")).toHaveLength(1);
    expect(findAll(element, "table.tests")).toHaveLength(0);
    expect(findAll(element, "table.events")).toHaveLength(0);

    conn.on("get_log", { entries: [] });
    find(element, ".kinds button.event").click();
    await settle(element);
    expect(findAll(element, "table")).toHaveLength(0);
    expect(text(find(element, ".empty"))).toBe("No events recorded yet.");
  });

  it("records a dose and a test from two buttons, each with its own dialog", async () => {
    const conn = connection();
    const element = await open(conn);
    expect(findAll(element, "tk-form")).toEqual([]);
    const buttons = findAll(element, ".record button.with-icon").map((button) => [
      button.className,
      text(button),
      button.querySelector("path")?.getAttribute("d"),
    ]);
    expect(buttons).toEqual([
      ["dose with-icon", "Record a dose", DOSE],
      ["test with-icon", "Record a test", TEST],
    ]);

    find(element, ".record button.dose").click();
    await settle(element);
    expect(find(element, "tk-dialog.dose").getAttribute("heading")).toBe("Record a dose");
    const dose = find(element, "tk-dialog tk-form.dose") as unknown as {
      fields: { name: string; options?: string[] }[];
    };
    expect(dose.fields[0]?.options).toEqual(["Easy Green"]);
    save(element, "tk-form.dose", { product: "Easy Green", amount_ml: 2 });
    await settle(element);
    expect(conn.last("record_dose").args).toEqual({ product: "Easy Green", amount_ml: 2 });
    expect(findAll(element, "tk-dialog")).toEqual([]);

    find(element, ".record button.test").click();
    await settle(element);
    expect(find(element, "tk-dialog.test").getAttribute("heading")).toBe("Record a test result");
    save(element, "tk-form.test", { source: "tap", ph: 7.4, ammonia: 0, notes: "Cloudy" });
    await settle(element);
    expect(conn.last("record_test").args).toEqual({
      source: "tap",
      values: { ph: 7.4, ammonia: 0 },
      notes: "Cloudy",
    });
    expect(findAll(element, "tk-dialog")).toEqual([]);

    find(element, ".record button.test").click();
    await settle(element);
    save(element, "tk-form.test", { nitrate: 10 });
    await settle(element);
    expect(conn.last("record_test").args).toEqual({ values: { nitrate: 10 } });

    find(element, ".record button.test").click();
    await settle(element);
    save(element, "tk-form.test", {});
    await settle(element);
    expect(conn.types().filter((type) => type === "tankkeeper/record_test").length).toBe(2);
    expect(findAll(element, "tk-dialog.test").length).toBe(1);
  });

  it("opens the test form for a reminder's task, and saving completes it once", async () => {
    const conn = connection();
    const element = mount<TkLog>("tk-log", {
      api: new TankkeeperApi(conn, "UTC"),
      recordTask: { form: "test", taskId: "s1@2026-12-05" },
    });
    await settle(element);

    expect(find(element, "tk-dialog.test").getAttribute("heading")).toBe("Record a test result");
    save(element, "tk-form.test", { nitrate: 40 });
    await settle(element);
    expect(conn.last("record_test").args).toEqual({
      values: { nitrate: 40 },
      task_id: "s1@2026-12-05",
    });
    expect(findAll(element, "tk-dialog")).toEqual([]);

    find(element, ".record button.test").click();
    await settle(element);
    save(element, "tk-form.test", { nitrate: 20 });
    await settle(element);
    expect(conn.last("record_test").args).toEqual({ values: { nitrate: 20 } });
  });

  it("saves a tap test from a reminder, leaving the server to decide it completes nothing", async () => {
    const conn = connection();
    const element = mount<TkLog>("tk-log", {
      api: new TankkeeperApi(conn, "UTC"),
      recordTask: { form: "test", taskId: "t9" },
    });
    await settle(element);

    save(element, "tk-form.test", { source: "tap", nitrate: 5 });
    await settle(element);

    expect(conn.last("record_test").args).toEqual({
      source: "tap",
      values: { nitrate: 5 },
      task_id: "t9",
    });
    expect(findAll(element, "tk-dialog")).toEqual([]);
  });

  it("opens the dose form for a dose task, starting with its product and amount, and saving completes it", async () => {
    const conn = connection();
    const element = mount<TkLog>("tk-log", {
      api: new TankkeeperApi(conn, "UTC"),
      recordTask: { form: "dose", taskId: "t4", text: "Easy Green 1.5 ml" },
    });
    await settle(element);

    const form = find(element, "tk-dialog.dose tk-form.dose") as unknown as { values: object };
    expect(form.values).toEqual({ product: "Easy Green", amount_ml: 1.5 });
    // The form sends only what was changed, so recording it as it starts sends nothing of its own.
    save(element, "tk-form.dose", {});
    await settle(element);
    expect(conn.last("record_dose").args).toEqual({
      product: "Easy Green",
      amount_ml: 1.5,
      task_id: "t4",
    });
    expect(findAll(element, "tk-dialog")).toEqual([]);

    find(element, ".record button.dose").click();
    await settle(element);
    expect((find(element, "tk-form.dose") as unknown as { values: object }).values).toEqual({});
    save(element, "tk-form.dose", { product: "Easy Green", amount_ml: 1 });
    await settle(element);
    expect(conn.last("record_dose").args).toEqual({ product: "Easy Green", amount_ml: 1 });
  });

  it("completes no task from the other form than the one a task asked for", async () => {
    const conn = connection();
    const element = mount<TkLog>("tk-log", {
      api: new TankkeeperApi(conn, "UTC"),
      recordTask: { form: "dose", taskId: "t4", text: "Easy Green 1 ml" },
    });
    await settle(element);

    find(element, ".record button.test").click();
    await settle(element);
    save(element, "tk-form.test", { nitrate: 10 });
    await settle(element);

    expect(conn.last("record_test").args).toEqual({ values: { nitrate: 10 } });
  });

  it("forgets the reminder's task when its test form is closed without saving", async () => {
    const conn = connection();
    const element = mount<TkLog>("tk-log", {
      api: new TankkeeperApi(conn, "UTC"),
      recordTask: { form: "test", taskId: "t9" },
    });
    await settle(element);

    find(element, "tk-dialog.test").dispatchEvent(new CustomEvent("tk-dialog-closed"));
    await settle(element);
    find(element, ".record button.test").click();
    await settle(element);
    save(element, "tk-form.test", { nitrate: 20 });
    await settle(element);

    expect(conn.last("record_test").args).toEqual({ values: { nitrate: 20 } });
  });

  it("shows why a dose was not recorded inside its dialog, which stays open", async () => {
    const conn = connection().fail("record_dose", "not_found", "No product Excel");
    const element = await open(conn);
    find(element, ".record button.dose").click();
    await settle(element);
    save(element, "tk-form.dose", { product: "Excel", amount_ml: 2 });
    await settle(element);
    const form = find(element, "tk-dialog.dose tk-form") as unknown as { error: string };
    expect(form.error).toBe("No product Excel");
    expect(findAll(element, "section > p.error")).toEqual([]);

    find(element, "tk-dialog.dose").dispatchEvent(new Event("tk-dialog-closed"));
    await settle(element);
    expect(findAll(element, "tk-dialog")).toEqual([]);
  });
});

describe("doseOf", () => {
  const products = ["Easy Green", "Bio-CO2"];

  it("reads the product, in its own spelling, and the amount of a dose task", () => {
    expect(doseOf("easy green 1.5 ml", products)).toEqual({
      product: "Easy Green",
      amount_ml: 1.5,
    });
    expect(doseOf(" Bio-CO2 2 ML ", products)).toEqual({ product: "Bio-CO2", amount_ml: 2 });
  });

  it.each(["Excel 2 ml", "Easy Green", "Easy Green 1..5 ml", "Trim plants"])(
    "starts the form empty for a text that is not a known product's dose: %s",
    (text) => {
      expect(doseOf(text, products)).toEqual({});
    },
  );

  it("reads back any product and amount a dose task is written with", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...products),
        fc.integer({ min: 1, max: 10_000 }).map((tenths) => tenths / 10),
        (product, amount) => {
          expect(doseOf(`${product} ${String(amount)} ml`, products)).toEqual({
            product,
            amount_ml: amount,
          });
        },
      ),
    );
  });
});
