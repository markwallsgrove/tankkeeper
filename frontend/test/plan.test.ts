import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TankkeeperApi } from "../src/api";
import "../src/views/plan";
import type { TkWeek } from "../src/tk-week";
import type { TkPlan } from "../src/views/plan";
import type { TkMenu } from "../src/tk-menu";
import { CHECK, DELETE, DOSE, HISTORY, PENCIL, PIN, SKIP, TEST } from "../src/buttons";
import type { Away } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const reminders = {
  notify: ["notify.phone"],
  status_notify: [],
  task_time: "09:00",
  dose_time: "12:00",
  resend_time: "21:00",
};
const tasks = [
  {
    id: "t1",
    date: "2026-11-26",
    slot: "task",
    time: "09:00",
    text: "Test water",
    state: "open",
    note: null,
    due: null,
    series_id: null,
    pinned: false,
    dose: null,
  },
  {
    id: "t2",
    date: "2026-11-27",
    slot: "dose",
    time: "12:00",
    text: "Dose Easy Green",
    state: "complete",
    note: "Done",
    due: null,
    series_id: null,
    pinned: false,
    dose: null,
  },
];
const occurrence = {
  id: "s1@2026-11-28",
  date: "2026-11-28",
  slot: "task",
  time: "09:00",
  text: "Water change 25%",
  state: "open",
  note: null,
  due: null,
  series_id: "s1",
  pinned: false,
  dose: null,
};
const series = [
  {
    id: "s1",
    start: "2026-11-26",
    slot: "task",
    text: "Water change 25%",
    note: "",
    every_days: null,
    weekdays: ["mon", "sat"],
    until: "2026-12-31",
    skipped: [],
    after: "s0",
    repeat: "every Mon and Sat until 2026-12-31",
  },
  {
    id: "s0",
    start: "2026-12-26",
    slot: "task",
    text: "Full test",
    note: "",
    every_days: 7,
    weekdays: [],
    until: null,
    skipped: [],
    after: "s1-old",
    repeat: "every 7 days",
  },
];

function connection(): FakeConnection {
  return new FakeConnection()
    .on("list_away", { away: [], away_today: null })
    .on("list_products", { products: [{ id: "co2", name: "Bio-CO2" }] })
    .on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [...tasks, occurrence],
      series,
      reminders,
    })
    .on("get_history", { history: [] })
    .on("add_task", { applied: true })
    .on("update_task", { applied: true })
    .on("remove_task", { applied: true })
    .on("complete_task", { applied: true })
    .on("skip_task", { applied: true });
}

/** The task's ⋮ menu. */
function menuOf(element: Element, taskId: string): TkMenu {
  return find(element, `li[data-task='${taskId}'] tk-menu`) as unknown as TkMenu;
}

/** Run an item from the task's ⋮ menu, and confirm it when it asks. */
async function pick(element: TkPlan, taskId: string, className: string): Promise<void> {
  const menu = menuOf(element, taskId);
  find(menu, "ha-icon-button.more").click();
  await settle(element);
  find(menu, `button.${className}`).click();
  await settle(element);
  if (findAll(menu, "[role=alertdialog]").length > 0) {
    find(menu, "button.confirm").click();
    await settle(element);
  }
}

const away: Away = {
  id: "a1",
  start: "2026-11-28",
  end: "2026-11-29",
  note: "Nobody visiting",
  last_home: "2026-11-27",
  first_back: "2026-11-30",
  tasks_changed: ["t2", "c1"],
  changes: [
    {
      task_id: "t2",
      text: "Dose Easy Green",
      from: "2026-11-28",
      to: "2026-11-27",
      skipped: false,
    },
    { task_id: "c1", text: "Full test", from: null, to: "2026-11-30", skipped: false },
  ],
};

/** A plan with a period away over the weekend, and a catch-up test after it. */
function awayConnection(): FakeConnection {
  const catchUp = { ...tasks[0], id: "c1", date: "2026-11-30", text: "Full test" };
  return connection()
    .on("list_away", { away: [away], away_today: null })
    .on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [...tasks, occurrence, catchUp],
      series,
      reminders,
    })
    .on("set_away", { applied: true, history: [] });
}

/** Run an item from the away period's ⋮ menu, and confirm it when it asks. */
async function pickAway(element: TkPlan, className: string): Promise<void> {
  const menu = find(element, ".away-card tk-menu");
  find(menu, "ha-icon-button.more").click();
  await settle(element);
  find(menu, `button.${className}`).click();
  await settle(element);
  if (findAll(menu, "[role=alertdialog]").length > 0) {
    find(menu, "button.confirm").click();
    await settle(element);
  }
}

function headings(element: Element): string[] {
  return findAll(element, ".day h3").map((heading) => heading.textContent.trim());
}

function save(element: Element, selector: string, detail: Record<string, unknown>): void {
  find(element, selector).dispatchEvent(
    new CustomEvent("tk-save", { detail, bubbles: true, composed: true }),
  );
}

describe("tk-plan", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 26, 10));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts today in Home Assistant's time zone", async () => {
    vi.setSystemTime(new Date("2026-11-26T12:00:00Z"));
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", {
      api: new TankkeeperApi(conn, "Pacific/Kiritimati"),
    });
    await settle(element);

    expect(conn.last("get_plan").args).toEqual({ start: "2026-11-27", end: "2026-12-24" });
  });

  it("shows four weeks on a rail of days: every day this week, then the days with tasks", async () => {
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [...tasks, occurrence, { ...tasks[0], id: "t9", date: "2026-12-10" }],
      series,
      reminders,
    });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    expect(conn.last("get_plan").args).toEqual({ start: "2026-11-26", end: "2026-12-23" });
    expect(headings(element)).toEqual([
      "Today, Thu 26 Nov",
      "Tomorrow, Fri 27 Nov",
      "Sat 28 Nov",
      "Sun 29 Nov",
      "Mon 30 Nov",
      "Tue 1 Dec",
      "Wed 2 Dec",
      "Thu 10 Dec",
    ]);
    expect(findAll(element, ".day.today")).toHaveLength(1);
    expect(text(find(element, ".day[data-day='2026-11-29']"))).toContain("Nothing planned");
    expect(text(find(element, ".head"))).toContain("To Wed 23 Dec");
    expect(text(find(element, ".end"))).toBe("End of the plan · Wed 23 Dec");

    const row = find(element, "li[data-task=t1]");
    expect(find(row, ".time").textContent.trim()).toBe("09:00");
    expect(find(row, ".name").textContent.trim()).toBe("Test water");
    expect(text(find(element, "li[data-task=t2]"))).toContain("Done");
  });

  it("lists a day's tasks by time, those without a time first", async () => {
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [
        { ...tasks[0], id: "late", time: "18:00" },
        { ...tasks[0], id: "early", time: "08:00" },
        { ...tasks[0], id: "none", time: null },
      ],
      series: [],
      reminders,
    });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    expect(findAll(element, "li[data-task]").map((row) => row.getAttribute("data-task"))).toEqual([
      "none",
      "early",
      "late",
    ]);
  });

  it("draws each task's kind as an icon on the rail", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);
    const dot = (taskId: string): [string, string | null] => {
      const found = find(element, `li[data-task='${taskId}'] .dot`);
      return [found.className, found.querySelector("path")?.getAttribute("d") ?? null];
    };

    expect(dot("t1")).toEqual(["dot test", TEST]);
    expect(dot("t2")).toEqual(["dot dose", DOSE]);
    expect(dot("s1@2026-11-28")[0]).toBe("dot task");
  });

  it("ticks an open task off from today or earlier, and shows done and skipped ones", async () => {
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [...tasks, occurrence, { ...tasks[0], id: "t3", state: "skip" }],
      series,
      reminders,
    });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    const tick = find(element, "li[data-task=t1] ha-icon-button.complete") as HTMLElement & {
      path: string;
    };
    expect([tick.getAttribute("label"), tick.path]).toEqual(["Done", CHECK]);
    expect(findAll(element, "li[data-task='s1@2026-11-28'] ha-icon-button.complete")).toHaveLength(
      0,
    );
    expect(findAll(element, "li[data-task=t2] ha-icon-button.complete")).toHaveLength(0);
    expect(find(element, "li[data-task=t2] .state").textContent.trim()).toBe("Done");
    expect(find(element, "li[data-task=t3] .state").textContent.trim()).toBe("Skipped");

    tick.click();
    await settle(element);
    expect(conn.last("complete_task").args).toEqual({ task_id: "t1" });
  });

  it("shows a task without a time, and errors", async () => {
    const conn = connection()
      .on("get_plan", {
        start: "2026-11-26",
        end: "2026-12-23",
        tasks: [{ ...tasks[0], time: null }],
        series: [],
        reminders,
      })
      .fail("remove_task", "not_found", "No task t1");
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    expect(find(element, "li[data-task=t1] .time").textContent.trim()).toBe("");
    expect(find(element, "li[data-task=t1] .name").textContent.trim()).toBe("Test water");
    await pick(element, "t1", "remove");
    expect(find(element, ".error").textContent).toBe("No task t1");
  });

  it("shows when there are no tasks", async () => {
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [],
      series: [],
      reminders,
    });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    expect(text(element)).toContain("No tasks in the next four weeks");
    expect(findAll(element, ".day")).toHaveLength(0);
  });

  it("puts skip, edit, pin, history and remove in each task's ⋮ menu, and remove asks first", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    const items = (taskId: string): [string, string, string | undefined][] =>
      menuOf(element, taskId).items.map((item) => [item.label, item.icon, item.confirm]);
    expect(items("t1")).toEqual([
      ["Skip", SKIP, undefined],
      ["Edit", PENCIL, undefined],
      ["Pin", PIN, undefined],
      ["History", HISTORY, undefined],
      ["Remove", DELETE, "Remove this task?"],
    ]);
    expect(items("t2").map(([label]) => label)).toEqual(["Edit", "Pin", "History", "Remove"]);
    expect(findAll(element, "li[data-task=t1] details")).toEqual([]);
    expect(findAll(element, "li[data-task=t1] .detail")).toEqual([]);

    await pick(element, "t1", "skip");
    expect(conn.last("skip_task").args).toEqual({ task_id: "t1" });
  });

  it("shows the day a late task was due", async () => {
    const late = { ...tasks[0], id: "late", due: "2026-11-24" };
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [late],
      series: [],
      reminders,
    });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    expect(text(find(element, "li[data-task=late] .detail"))).toBe("Due Tue 24 Nov");
  });

  it("pins a task from its ⋮ menu, shows the pin and unpins it", async () => {
    const pinned = { ...tasks[0], pinned: true };
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [pinned],
      series: [],
      reminders,
    });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    expect(findAll(element, "li[data-task=t1] .name ha-svg-icon.pinned")).toHaveLength(1);
    expect(menuOf(element, "t1").items.find((item) => item.className === "pin")?.label).toBe(
      "Unpin",
    );
    await pick(element, "t1", "pin");
    expect(conn.last("update_task").args).toEqual({ task_id: "t1", pinned: false });
  });

  it("adds a repeating task", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    find(element, "ha-icon-button.add").click();
    await settle(element);
    const add = find(element, "tk-dialog tk-form.add") as unknown as { fields: { name: string }[] };
    expect(add.fields.map((field) => field.name)).toEqual([
      "text",
      "date",
      "note",
      "every_days",
      "weekdays",
      "until",
    ]);

    save(element, "tk-dialog tk-form.add", {
      text: "Water change",
      every_days: 7,
      until: "2026-12-31",
    });
    await settle(element);

    expect(conn.last("add_task").args).toEqual({
      text: "Water change",
      every_days: 7,
      until: "2026-12-31",
    });
  });

  it("marks a repeating task and says how it repeats", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);

    const row = find(element, "li[data-task='s1@2026-11-28']");
    expect(findAll(row, "ha-svg-icon.repeat")).toHaveLength(1);
    expect(text(row)).toContain("every Mon and Sat until 2026-12-31 · after Full test");
    expect(findAll(find(element, "li[data-task=t1]"), "ha-svg-icon.repeat")).toEqual([]);
  });

  it("edits one occurrence, or it and every later one", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    const selector = "tk-dialog.edit tk-form";
    const edit = (taskId: string): Promise<void> => pick(element, taskId, "edit");
    await edit("s1@2026-11-28");
    const form = find(element, selector) as unknown as {
      fields: { name: string }[];
      values: Record<string, unknown>;
    };
    expect(form.fields.map((field) => field.name)).toEqual([
      "text",
      "product_id",
      "amount_ml",
      "date",
      "slot",
      "state",
      "note",
      "scope",
      "every_days",
      "weekdays",
      "until",
    ]);
    expect(form.values).toMatchObject({
      text: "Water change 25%",
      scope: "this",
      every_days: null,
      weekdays: ["mon", "sat"],
      until: "2026-12-31",
    });

    save(element, selector, { state: "complete" });
    await settle(element);
    expect(conn.last("update_task").args).toEqual({ task_id: "s1@2026-11-28", state: "complete" });

    await edit("s1@2026-11-28");

    save(element, selector, { scope: "future", every_days: 3, weekdays: [], until: "" });
    await settle(element);
    expect(conn.last("update_task").args).toEqual({
      task_id: "s1@2026-11-28",
      scope: "future",
      every_days: 3,
      until: "",
    });

    await edit("t1");
    expect(
      (find(element, selector) as unknown as { fields: { name: string }[] }).fields.length,
    ).toBe(7);
  });

  it("adds a dose of a product in use, which sends the product and amount and no text", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    find(element, "ha-icon-button.add").click();
    await settle(element);
    expect(find(element, ".kind button.todo").getAttribute("aria-pressed")).toBe("true");

    find(element, ".kind button.dose").click();
    await settle(element);
    const add = find(element, "tk-dialog tk-form.add") as unknown as {
      fields: { name: string; required?: boolean; labels?: Record<string, string> }[];
    };
    expect(add.fields.slice(0, 2)).toMatchObject([
      { name: "product_id", required: true, labels: { co2: "Bio-CO2" } },
      { name: "amount_ml", required: true },
    ]);
    expect(find(element, "tk-dialog p.muted").textContent).toContain("logs this dose");

    save(element, "tk-dialog tk-form.add", { product_id: "co2", amount_ml: 1.5, every_days: 1 });
    await settle(element);
    expect(conn.last("add_task").args).toEqual({
      every_days: 1,
      dose: { product_id: "co2", amount_ml: 1.5 },
    });

    find(element, "ha-icon-button.add").click();
    await settle(element);
    expect(find(element, ".kind button.todo").getAttribute("aria-pressed")).toBe("true");
    find(element, ".kind button.dose").click();
    find(element, ".kind button.todo").click();
    await settle(element);
    expect(findAll(element, "tk-dialog p.muted")).toEqual([]);
  });

  it("says where to add a product when there is none to dose", async () => {
    const conn = connection().on("list_products", { products: [] });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    find(element, "ha-icon-button.add").click();
    await settle(element);
    find(element, ".kind button.dose").click();
    await settle(element);
    expect(find(element, "tk-dialog p.muted").textContent).toContain("Tank page");
  });

  it("edits a dose's product and amount, sending the whole dose", async () => {
    const dose = { product_id: "co2", product: "Bio-CO2", amount_ml: 1.5 };
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [...tasks.map((task) => (task.id === "t2" ? { ...task, dose } : task)), occurrence],
      series,
      reminders,
    });
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    await pick(element, "t2", "edit");
    const selector = "tk-dialog.edit tk-form";
    const form = find(element, selector) as unknown as {
      fields: { name: string }[];
      values: Record<string, unknown>;
    };
    expect(form.fields.map((field) => field.name)).toEqual([
      "product_id",
      "amount_ml",
      "date",
      "state",
      "note",
    ]);
    expect(form.values).toMatchObject({ product_id: "co2", amount_ml: 1.5 });

    save(element, selector, { amount_ml: 2 });
    await settle(element);
    expect(conn.last("update_task").args).toEqual({
      task_id: "t2",
      dose: { product_id: "co2", amount_ml: 2 },
    });
  });

  it("turns a to-do into a dose once it has a product and amount", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    await pick(element, "t1", "edit");
    save(element, "tk-dialog.edit tk-form", {
      text: "ignored",
      slot: "task",
      product_id: "co2",
      amount_ml: 3,
    });
    await settle(element);
    expect(conn.last("update_task").args).toEqual({
      task_id: "t1",
      dose: { product_id: "co2", amount_ml: 3 },
    });
  });

  it("removes one occurrence, or it and every later one", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    expect(menuOf(element, "t1").items.map((item) => item.className)).not.toContain(
      "remove-future",
    );
    expect(menuOf(element, "s1@2026-11-28").items.at(-1)?.confirm).toBe(
      "Remove this and every later one?",
    );

    await pick(element, "s1@2026-11-28", "remove");
    expect(conn.last("remove_task").args).toEqual({ task_id: "s1@2026-11-28" });

    await pick(element, "s1@2026-11-28", "remove-future");
    expect(conn.last("remove_task").args).toEqual({ task_id: "s1@2026-11-28", scope: "future" });
  });

  it("shows the week above the list, from today", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);

    const week = find(element, "tk-week") as unknown as TkWeek;
    expect([week.start, week.end, week.today]).toEqual(["2026-11-26", "2026-12-23", "2026-11-26"]);
    expect(week.tasks.map((task) => task.id)).toEqual(["t1", "t2", "s1@2026-11-28"]);
    expect(week.picked).toBeUndefined();
    expect(
      element.shadowRoot?.querySelector("section")?.firstElementChild?.nextElementSibling?.tagName,
    ).toBe("TK-WEEK");
  });

  it("scrolls to a task's row when its chip is clicked", async () => {
    const scrolled: string[] = [];
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value(this: Element) {
        scrolled.push(this.getAttribute("data-task") ?? "");
      },
    });
    try {
      const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
      await settle(element);
      const week = find(element, "tk-week");
      await settle(week as unknown as TkWeek);

      find(week, ".strip button[data-day='2026-11-26']").click();
      await settle(element);
      expect(findAll(element, "li[data-task]")).toHaveLength(1);
      find(week, ".chip[data-task=t2]").click();
      await settle(element);
      expect((week as unknown as TkWeek).picked).toBeUndefined();
      expect(findAll(element, "li[data-task]")).toHaveLength(3);
      expect(scrolled).toEqual(["t2"]);
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
    expect("scrollIntoView" in Element.prototype).toBe(false);
  });

  it("drops the day filter when the week moves off the day", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);
    const week = find(element, "tk-week");
    await settle(week as unknown as TkWeek);
    find(week, ".strip button[data-day='2026-11-27']").click();
    await settle(element);

    find(week, "button.next").click();
    await settle(element);
    expect(findAll(element, ".filter")).toEqual([]);

    find(week, ".strip button[data-day='2026-12-01']").click();
    await settle(element);
    week.dispatchEvent(new CustomEvent("tk-week-change", { detail: "2026-11-30" }));
    await settle(element);
    expect(text(find(element, ".filter"))).toContain("Showing Tue 1 Dec");
  });

  it("drops the day filter when a reload moves the day out of the plan", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);
    find(find(element, "tk-week"), ".strip button[data-day='2026-11-26']").click();
    await settle(element);
    expect(findAll(element, ".filter")).toHaveLength(1);

    vi.setSystemTime(new Date(2026, 10, 27, 10));
    find(element, "ha-icon-button.add").click();
    await settle(element);
    save(element, "tk-dialog tk-form.add", { date: "2026-11-30", slot: "task", text: "Trim" });
    await settle(element);

    expect(findAll(element, ".filter")).toEqual([]);
    expect((find(element, "tk-week") as unknown as TkWeek).picked).toBeUndefined();
  });

  it("shows only the day tapped in the strip, until it is tapped again or Show all", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);
    const week = find(element, "tk-week");
    const pickDay = async (day: string): Promise<void> => {
      week.dispatchEvent(new CustomEvent("tk-pick-day", { detail: day }));
      await settle(element);
    };

    await pickDay("2026-11-27");
    expect(headings(element)).toEqual(["Tomorrow, Fri 27 Nov"]);
    expect((week as unknown as TkWeek).picked).toBe("2026-11-27");
    expect(text(find(element, ".filter"))).toContain("Showing Tomorrow, Fri 27 Nov");

    await pickDay("2026-11-27");
    expect(headings(element)).toHaveLength(7);

    await pickDay("2026-11-30");
    expect(headings(element)).toEqual(["Mon 30 Nov"]);
    expect(text(find(element, ".day"))).toContain("Nothing planned");
    find(element, ".filter button").click();
    await settle(element);
    expect(headings(element)).toHaveLength(7);
    expect(findAll(element, ".filter")).toEqual([]);
  });

  it("adds a task in its own dialog, which closes after the save", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    expect(findAll(element, "tk-form")).toEqual([]);

    find(element, "ha-icon-button.add").click();
    await settle(element);
    expect(find(element, "tk-dialog.add").getAttribute("heading")).toBe("Add a task");

    save(element, "tk-dialog tk-form.add", { text: "Trim", date: "2026-11-28" });
    await settle(element);
    expect(conn.last("add_task").args).toEqual({ text: "Trim", date: "2026-11-28" });
    expect(findAll(element, "tk-dialog")).toEqual([]);
  });

  it("keeps the add dialog open with nothing to add, and shows errors in it", async () => {
    const conn = connection().fail("add_task", "invalid_input", "No date");
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);
    find(element, "ha-icon-button.add").click();
    await settle(element);

    save(element, "tk-form.add", {});
    await settle(element);
    expect(conn.types()).not.toContain("tankkeeper/add_task");

    save(element, "tk-form.add", { text: "Trim" });
    await settle(element);
    const form = find(element, "tk-dialog tk-form.add") as unknown as { error: string };
    expect(form.error).toBe("No date");
    expect(findAll(element, "section > p.error")).toEqual([]);
  });

  it("edits a task in its own dialog, and removes it", async () => {
    const conn = connection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    await pick(element, "t1", "edit");
    const form = find(element, "tk-dialog.edit tk-form") as unknown as { values: { id: string } };
    expect(form.values.id).toBe("t1");
    save(element, "tk-dialog.edit tk-form", { state: "skip" });
    await settle(element);
    expect(conn.last("update_task").args).toEqual({ task_id: "t1", state: "skip" });
    expect(findAll(element, "tk-dialog")).toEqual([]);

    await pick(element, "t1", "remove");
    expect(conn.last("remove_task").args).toEqual({ task_id: "t1" });
  });

  it("opens and closes a task's history from its ⋮ menu", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);
    expect(findAll(element, "li[data-task=t1] tk-history")).toEqual([]);

    await pick(element, "t1", "history");
    const history = find(element, "li[data-task=t1] tk-history") as unknown as {
      collection: string;
      recordId: string;
    };
    expect([history.collection, history.recordId]).toEqual(["tasks", "t1"]);

    await pick(element, "t1", "history");
    expect(findAll(element, "li[data-task=t1] tk-history")).toEqual([]);
  });

  it("shows the reminders read-only, with their history and no cog", async () => {
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(connection()) });
    await settle(element);

    const card = find(element, "#reminders");
    expect(text(card)).toContain("Notify services for reminders notify.phone");
    expect(text(card)).toContain("Notify services for status alerts Not set");
    expect(text(card)).toContain("Task reminder time 09:00");
    expect(findAll(card, "tk-form")).toEqual([]);
    expect(findAll(card, "ha-icon-button.settings")).toEqual([]);
    find(card, "ha-icon-button.history").click();
    await settle(element);
    const history = find(card, "tk-history") as unknown as { collection: string; recordId: string };
    expect([history.collection, history.recordId]).toEqual(["settings", "reminders"]);
  });

  it("shows an away period as a card, hatched days and one band on the rail", async () => {
    const conn = awayConnection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    expect(text(find(element, ".away-card"))).toContain(
      "Away in 2 days Sat 28 to Sun 29 Nov 2 days · Nobody visiting",
    );
    expect(text(find(element, ".away-card dl"))).toBe(
      "Last day home Fri 27 Nov First day back Mon 30 Nov Tasks changed 2",
    );
    expect((find(element, "tk-week") as unknown as TkWeek).away).toEqual([away]);
    expect(headings(element).slice(0, 4)).toEqual([
      "Today, Thu 26 Nov",
      "Tomorrow, Fri 27 Nov Last day home",
      "Mon 30 Nov First day back",
      "Tue 1 Dec",
    ]);
    expect(text(find(element, "li.away-band"))).toBe(
      "Away, Sat 28 to Sun 29 Nov Water change 25% on Sat 28 Nov is still planned",
    );
    expect(text(find(element, "li[data-task=t2] .detail"))).toContain("Moved from Sat 28 Nov");
    expect(text(find(element, "li[data-task=c1] .detail"))).toContain("Catch-up");

    find(element, "tk-week").dispatchEvent(
      new CustomEvent("tk-pick-day", { detail: "2026-11-28", bubbles: true, composed: true }),
    );
    await settle(element);
    expect(findAll(element, "li.away-band")).toEqual([]);
    expect(headings(element)).toEqual(["Sat 28 Nov"]);
  });

  it("adds, edits, shows the history of and removes an away period", async () => {
    const conn = awayConnection();
    const element = mount<TkPlan>("tk-plan", { api: new TankkeeperApi(conn) });
    await settle(element);

    find(element, "ha-icon-button.add-away").click();
    await settle(element);
    const dialog = find(element, "tk-dialog.away");
    expect(dialog.getAttribute("heading")).toBe("Add an away period");
    const form = find(element, "tk-dialog.away tk-away-form") as unknown as { period?: Away };
    expect(form.period).toBeUndefined();
    const loads = conn.types().filter((type) => type === "tankkeeper/list_away").length;
    find(element, "tk-dialog.away tk-away-form").dispatchEvent(
      new CustomEvent("tk-away-saved", { bubbles: true, composed: true }),
    );
    await settle(element);
    expect(findAll(element, "tk-dialog")).toEqual([]);
    expect(conn.types().filter((type) => type === "tankkeeper/list_away").length).toBe(loads + 1);

    await pickAway(element, "edit");
    expect(find(element, "tk-dialog.away").getAttribute("heading")).toBe("Change the away period");
    expect((find(element, "tk-away-form") as unknown as { period: Away }).period).toEqual(away);
    find(element, "tk-away-form").dispatchEvent(
      new CustomEvent("tk-cancel", { bubbles: true, composed: true }),
    );
    await settle(element);
    expect(findAll(element, "tk-dialog")).toEqual([]);

    await pickAway(element, "history");
    const history = find(element, ".away-card tk-history") as unknown as {
      collection: string;
      recordId: string;
    };
    expect([history.collection, history.recordId]).toEqual(["away", "a1"]);

    await pickAway(element, "remove");
    expect(conn.last("set_away").args).toEqual({ action: "remove", away_id: "a1" });
  });
});
