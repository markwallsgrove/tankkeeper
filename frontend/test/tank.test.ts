import { describe, expect, it } from "vitest";
import { TankkeeperApi } from "../src/api";
import { CHANGED } from "../src/base";
import "../src/views/tank";
import type { TkTank } from "../src/views/tank";
import type { CameraInfo, ClaudeSettings, FeedingInfo, Light } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";
import { efx, efxWithSprayBar, filterInfo } from "./filter-fixture";

const tank = {
  tank: {
    name: "Nano",
    volume_litres: 60,
    dosing_volume_litres: 54,
    temperature_c: 24,
    notes: "",
    stage: "cycling",
  },
  water: { source: "supplier", ph: 7.4, kh: 5 },
  proposals_waiting: 0,
};
const status = {
  status: null,
  checked: null,
  check_in: null,
  rules: [],
  stage: "cycling",
  settings: { nitrogen_watch: 2, nitrogen_act: 4 },
};
const reminders = {
  notify: ["notify.phone"],
  status_notify: [],
  task_time: "09:00",
  dose_time: "12:00",
  resend_time: "21:00",
};
const light: Light = {
  id: "light1",
  entity_id: "light.tank",
  model: "Chihiros WRGB II",
  control: "dimmable",
  on: "13:00",
  off: "20:00",
  brightness_pct: 60,
  ramp_minutes: 30,
  today: { day: "2026-11-26", on: "14:00", off: "20:00" },
  state: "on",
  needs_helpers: false,
  schedule: { on: "13:00", off: "20:00", brightness_pct: 60, ramp_minutes: 30 },
  automation: { entity_id: "automation.tank_light", state: "on", id: "tank_light" },
  problem: false,
  problems: [],
  on_periods: [["2026-11-25T13:00:00+00:00", "2026-11-25T20:00:00+00:00"]],
};
const camera: CameraInfo = {
  camera: "camera.tank",
  check_time: "14:00",
  after_test: false,
  alerts: true,
  keep_days: 30,
  check_plants: true,
  check_fish: true,
  thorough_days: [],
  latest: null,
  open: [],
};
const claude: ClaudeSettings = {
  agent: "conversation.claude",
  ai_task: "ai_task.claude",
  review_on: ["test"],
  comments: true,
  daily_time: null,
  daily_cap: 5,
  chat_agent: "conversation.claude",
  model_note: "",
};
const fern = {
  id: "c1",
  number: 1,
  type: "plant",
  name: "Java fern",
  count: 2,
  where: "Back",
  zone: "back_left",
  added: "2026-11-20",
  removed: null,
  notes: "",
};
const rock = {
  id: "c2",
  number: 2,
  type: "rock",
  name: "Seiryu",
  count: 3,
  where: "",
  zone: null,
  added: "2026-11-19",
  removed: null,
  notes: "",
};
const product = {
  id: "p1",
  name: "Easy Green",
  purpose: "Fertiliser",
  label_dose: { amount_ml: 5, per_litres: 100, frequency: "weekly" },
  label_dose_for_tank_ml: 2.7,
  your_dose: "1 ml daily",
  notes: "Shake first",
  links: ["https://example.com/easy-green"],
};

const feedingOff: FeedingInfo = {
  enabled: false,
  meals: [],
  fast_days: [],
  rise_watch: 2,
  food_left_watch: 2,
  today: "2026-11-26",
  meals_today: [],
  signs: {
    too_much: false,
    nitrate_per_day: null,
    nitrate_since: null,
    food_left: 0,
    reasons: [],
    action: null,
  },
};

function connection(lights: Light[] = [light]): FakeConnection {
  return new FakeConnection()
    .on("get_tank", tank)
    .on("get_status", status)
    .on("get_plan", { start: "2026-11-26", end: "2026-12-03", tasks: [], series: [], reminders })
    .on("get_filter", { today: "2026-11-26", cycling: false, filters: [] })
    .on("get_feeding", feedingOff)
    .on("get_light", { today: "2026-11-26", lights, next_change: null })
    .on("get_camera", camera)
    .on("get_claude", claude)
    .fail("cloud_settings", "not_linked", "This tank is not linked to TankKeeper Cloud")
    .on("list_contents", (message) =>
      (message.args as { include_removed?: boolean }).include_removed === true
        ? { contents: [fern, rock, { ...rock, id: "c3", name: "Old wood", removed: "2026-11-01" }] }
        : { contents: [fern, rock] },
    )
    .on("list_products", { products: [product] })
    .on("get_history", { history: [] })
    .on("add_content", { applied: true })
    .on("update_content", { applied: true })
    .on("remove_content", { applied: true })
    .on("add_product", { applied: true })
    .on("update_product", { applied: true })
    .on("remove_product", { applied: true })
    .on("set_tank", { applied: true })
    .on("set_water", { applied: true })
    .on("set_rules", { applied: true })
    .on("set_reminders", { applied: true })
    .on("set_camera", { applied: true })
    .on("set_claude", { applied: true })
    .on("set_light", { applied: true })
    .on("set_filter", { applied: true })
    .on("record_filter_check", { recorded: true });
}

async function view(conn = connection(), narrow = false): Promise<TkTank> {
  const element = mount<TkTank>("tk-tank", { api: new TankkeeperApi(conn), narrow });
  await settle(element);
  return element;
}

async function open(element: TkTank, section: string): Promise<void> {
  find(element, `button[data-section=${section}]`).click();
  await settle(element);
}

function save(element: Element, selector: string, detail: Record<string, unknown>): void {
  find(element, selector).dispatchEvent(
    new CustomEvent("tk-save", { detail, bubbles: true, composed: true }),
  );
}

/** Run an item from a row's ⋮ menu, and confirm it when it asks. */
async function pick(element: TkTank, row: string, className: string): Promise<void> {
  const menu = find(element, `${row} tk-menu`);
  find(menu, "ha-icon-button.more").click();
  await settle(element);
  find(menu, `button.${className}`).click();
  await settle(element);
  if (findAll(menu, "[role=alertdialog]").length > 0) {
    find(menu, "button.confirm").click();
    await settle(element);
  }
}

function sections(element: Element): string[] {
  return findAll(element, "section[id]").map((section) => section.id);
}

describe("tk-tank on a desktop", () => {
  it("has a side nav with an icon, a label and a count, and shows one section at a time", async () => {
    const element = await view();

    const nav = findAll(element, "nav button[data-section]");
    expect(nav.map((button) => button.getAttribute("data-section"))).toEqual([
      "contents",
      "products",
      "filters",
      "feeding",
      "tank",
      "water",
      "lights",
      "limits",
      "notifications",
      "camera",
      "claude",
    ]);
    expect(nav.every((button) => button.querySelector("ha-svg-icon") !== null)).toBe(true);
    expect(text(find(element, "nav button[data-section=contents]"))).toBe("Contents 2");
    expect(text(find(element, "nav button[data-section=products]"))).toBe("Products 1");
    expect(text(find(element, "nav button[data-section=lights]"))).toBe("Lights 1");
    expect(sections(element)).toEqual(["contents"]);
    expect(find(element, "nav button[data-section=contents]").getAttribute("aria-current")).toBe(
      "page",
    );

    await open(element, "water");

    expect(sections(element)).toEqual(["water"]);
    expect(findAll(element, "button.back")).toEqual([]);
  });

  it("shows when the tank cannot be loaded", async () => {
    const element = await view(connection().fail("get_tank", "not_loaded", "Not loaded"));

    expect(text(find(element, ".error"))).toBe("Not loaded");
  });
});

describe("tk-tank on a phone", () => {
  it("shows the tank, what is in it and the settings as lists, each with a summary", async () => {
    const element = await view(connection(), true);

    expect(sections(element)).toEqual([]);
    expect(findAll(element, "nav")).toEqual([]);
    expect(text(find(element, ".hero"))).toContain("Nano");
    expect(text(find(element, ".hero"))).toContain("60 L · Cycling");
    expect(
      findAll(element, "ul.in-tank button").map((button) => button.getAttribute("data-section")),
    ).toEqual(["contents", "products", "filters"]);
    expect(text(find(element, "ul.in-tank button[data-section=filters]"))).toContain(
      "No filters yet",
    );
    expect(text(find(element, "ul.in-tank button[data-section=contents]"))).toContain(
      "1 plant · 1 rock",
    );
    expect(
      findAll(element, "ul.settings button").map((button) => button.getAttribute("data-section")),
    ).toEqual([
      "feeding",
      "tank",
      "water",
      "lights",
      "limits",
      "notifications",
      "camera",
      "claude",
    ]);
    expect(text(find(element, "ul.settings button[data-section=feeding]"))).toContain("Off");
    expect(text(find(element, "ul.settings button[data-section=tank]"))).toContain("60 L · 24 °C");
    expect(text(find(element, "ul.settings button[data-section=water]"))).toContain(
      "pH 7.4 · KH 5",
    );
    expect(text(find(element, "ul.settings button[data-section=notifications]"))).toContain(
      "Tasks 09:00 · Doses 12:00",
    );
    expect(text(find(element, "ul.settings button[data-section=camera]"))).toContain("camera.tank");
  });

  it("counts the meals and opens the feeding settings", async () => {
    const meal = { anchor: "light_on" as const, offset_minutes: 30, food: "Flakes", amount: "" };
    const element = await view(
      connection().on("get_feeding", { ...feedingOff, enabled: true, meals: [meal, meal] }),
      true,
    );

    expect(text(find(element, "ul.settings button[data-section=feeding]"))).toContain("2 meals");
    await open(element, "feeding");
    expect(findAll(element, "tk-feeding")).toHaveLength(1);
  });

  it("opens a section on its own page, with Back to the lists", async () => {
    const element = await view(connection(), true);

    await open(element, "water");
    expect(sections(element)).toEqual(["water"]);
    expect(findAll(element, ".hero")).toEqual([]);

    find(element, "button.back").click();
    await settle(element);
    expect(sections(element)).toEqual([]);
    expect(findAll(element, ".hero").length).toBe(1);
  });
});

describe("tk-tank contents", () => {
  it("shows the contents in a table with their kind, count, place and date", async () => {
    const element = await view();

    expect(findAll(element, "#contents th").map(text)).toEqual([
      "Name",
      "Kind",
      "Qty",
      "Where",
      "Added",
      "",
    ]);
    expect(findAll(element, "#contents tr[data-id=c1] td").slice(0, 5).map(text)).toEqual([
      "1 Java fern",
      "Plant",
      "2",
      "Back left · Back",
      "2026-11-20",
    ]);
    expect(findAll(element, "#contents tr[data-id=c2] td").slice(0, 5).map(text)).toEqual([
      "2 Seiryu",
      "Rock",
      "3",
      "Not placed",
      "2026-11-19",
    ]);
    expect(findAll(element, "#contents tk-tank-map").length).toBe(1);
  });

  it("filters the table by kind", async () => {
    const element = await view();
    const filter = find(element, "select.kind-filter") as HTMLSelectElement;
    expect(findAll(filter, "option").map(text)).toEqual(["All kinds", "Plant", "Rock"]);

    filter.value = "rock";
    filter.dispatchEvent(new Event("change"));
    await settle(element);

    expect(
      findAll(element, "#contents tbody tr").map((row) => row.getAttribute("data-id")),
    ).toEqual(["c2"]);
  });

  it("adds, edits, moves and removes contents", async () => {
    const conn = connection();
    const element = await view(conn);
    let changes = 0;
    element.addEventListener(CHANGED, () => (changes += 1));

    find(element, "#contents button.add").click();
    await settle(element);
    save(element, "tk-form.add", { type: "fish", name: "Otocinclus", count: 3 });
    await settle(element);
    expect(conn.last("add_content").args).toEqual({ type: "fish", name: "Otocinclus", count: 3 });
    expect(findAll(element, "tk-dialog")).toEqual([]);

    await pick(element, "#contents tr[data-id=c1]", "edit");
    save(element, "tk-form.edit", { count: 4, zone: "" });
    await settle(element);
    expect(conn.last("update_content").args).toEqual({ content_id: "c1", count: 4, zone: null });

    find(element, "tk-tank-map").dispatchEvent(
      new CustomEvent("tk-move", { detail: { id: "c2", zone: "front_right" } }),
    );
    await settle(element);
    expect(conn.last("update_content").args).toEqual({ content_id: "c2", zone: "front_right" });

    await pick(element, "#contents tr[data-id=c2]", "remove");
    expect(conn.last("remove_content").args).toEqual({ content_id: "c2" });
    expect(changes).toBe(4);
  });

  it("opens a record's history from its menu", async () => {
    const element = await view();

    await pick(element, "#contents tr[data-id=c1]", "history");

    const history = find(element, "#contents tk-history") as unknown as {
      collection: string;
      recordId: string;
    };
    expect([history.collection, history.recordId]).toEqual(["contents", "c1"]);
  });

  it("shows removed contents when asked, without a way to remove them again", async () => {
    const element = await view();
    const toggle = find(element, "#contents input.show-removed") as HTMLInputElement;

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await settle(element);

    expect(text(find(element, "#contents tr[data-id=c3]"))).toContain("Removed 2026-11-01");
    const menu = find(element, "#contents tr[data-id=c3] tk-menu");
    find(menu, "ha-icon-button.more").click();
    await settle(element);
    expect(findAll(menu, "button.remove")).toEqual([]);
  });

  it("shows an empty state with one action when the tank is empty", async () => {
    const element = await view(connection().on("list_contents", { contents: [] }));

    expect(findAll(element, "#contents table")).toEqual([]);
    expect(text(find(element, "#contents .empty"))).toContain("Nothing in the tank yet");
    expect(findAll(element, "#contents .empty button.add").length).toBe(1);
  });

  it("can show removed contents when everything has been removed", async () => {
    const conn = connection().on("list_contents", (message) =>
      (message.args as { include_removed?: boolean }).include_removed === true
        ? { contents: [{ ...rock, id: "c3", name: "Old wood", removed: "2026-11-01" }] }
        : { contents: [] },
    );
    const element = await view(conn);
    const toggle = find(element, "#contents .empty input.show-removed") as HTMLInputElement;

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await settle(element);

    expect(text(find(element, "#contents tr[data-id=c3]"))).toContain("Removed 2026-11-01");
  });

  it("shows every kind again once the kind filtered by is gone", async () => {
    let contents = [fern, rock];
    const conn = connection().on("list_contents", () => ({ contents }));
    const element = await view(conn);
    const filter = find(element, "select.kind-filter") as HTMLSelectElement;
    filter.value = "rock";
    filter.dispatchEvent(new Event("change"));
    await settle(element);

    contents = [fern];
    await pick(element, "#contents tr[data-id=c2]", "remove");

    expect(
      findAll(element, "#contents tbody tr").map((row) => row.getAttribute("data-id")),
    ).toEqual(["c1"]);
    expect((find(element, "select.kind-filter") as HTMLSelectElement).value).toBe("");
  });

  it("closes a record's dialog without saving when nothing changed", async () => {
    const conn = connection();
    const element = await view(conn);

    await pick(element, "#contents tr[data-id=c1]", "edit");
    save(element, "tk-form.edit", {});
    await settle(element);

    expect(findAll(element, "tk-dialog")).toEqual([]);
    expect(conn.types()).not.toContain("tankkeeper/update_content");
  });

  it("asks for each setting the backend cannot empty, and lets the rest be emptied", async () => {
    const element = await view();
    await open(element, "water");
    find(element, "#water button.edit").click();
    await settle(element);

    const required = (name: string): boolean =>
      (find(find(element, "#water tk-form"), `[name=${name}]`) as HTMLInputElement).required;
    expect(["source", "ph", "kh", "gh", "notes"].map(required)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe("tk-tank products", () => {
  it("shows removed products when asked", async () => {
    const conn = connection().on("list_products", (message) =>
      (message.args as { include_removed?: boolean }).include_removed === true
        ? { products: [product, { ...product, id: "p2", name: "Old", removed: "2026-11-01" }] }
        : { products: [product] },
    );
    const element = await view(conn);
    await open(element, "products");
    const toggle = find(element, "#products input.show-removed") as HTMLInputElement;

    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await settle(element);

    expect(conn.last("list_products").args).toEqual({ include_removed: true });
    expect(text(find(element, "tr[data-id=p2]"))).toContain("Removed 2026-11-01");
  });

  it("shows the products in a table with the label dose for the tank", async () => {
    const element = await view();
    await open(element, "products");

    expect(findAll(element, "#products th").map(text)).toEqual([
      "Name",
      "Purpose",
      "Your dose",
      "Label",
      "",
    ]);
    expect(findAll(element, "#products tr[data-id=p1] td").slice(0, 4).map(text)).toEqual([
      "Easy Green",
      "Fertiliser",
      "1 ml daily",
      "5 ml per 100 l, weekly (2.7 ml here)",
    ]);
  });

  it("shows a product without a label dose", async () => {
    const element = await view(
      connection().on("list_products", {
        products: [{ id: "p3", name: "Plain", purpose: "", label_dose: null, your_dose: "" }],
      }),
    );
    await open(element, "products");

    expect(findAll(element, "#products tr[data-id=p3] td").slice(0, 4).map(text)).toEqual([
      "Plain",
      "",
      "",
      "",
    ]);
  });

  it("adds, edits and removes products, with the label dose in its own fields", async () => {
    const conn = connection();
    const element = await view(conn);
    await open(element, "products");

    find(element, "#products button.add").click();
    await settle(element);
    save(element, "tk-form.add", { name: "Prime", purpose: "Dechlorinator" });
    await settle(element);
    expect(conn.last("add_product").args).toEqual({ name: "Prime", purpose: "Dechlorinator" });

    await pick(element, "#products tr[data-id=p1]", "edit");
    const form = find(element, "tk-form.edit") as unknown as { values: Record<string, unknown> };
    expect(form.values).toMatchObject({
      label_amount_ml: 5,
      label_per_litres: 100,
      label_frequency: "weekly",
    });
    save(element, "tk-form.edit", { label_amount_ml: 6 });
    await settle(element);
    expect(conn.last("update_product").args).toEqual({ product_id: "p1", label_amount_ml: 6 });

    await pick(element, "#products tr[data-id=p1]", "remove");
    expect(conn.last("remove_product").args).toEqual({ product_id: "p1" });
  });
});

describe("tk-tank settings", () => {
  it.each([
    ["tank", "Volume (litres) 60", ["tank", "tank"]],
    ["water", "pH 7.4", ["water", "water"]],
    ["limits", "Ammonia or nitrite Watch above (ppm) 2", ["settings", "rules"]],
    ["notifications", "Tasks at 09:00", ["settings", "reminders"]],
    ["camera", "Keep photos for (days) 30", ["settings", "camera"]],
    ["claude", "Claude comments a day, at most 5", ["settings", "claude"]],
  ])("shows the %s settings as a card with their values and history", async (id, fact, record) => {
    const element = await view();
    await open(element, id);

    expect(text(find(element, `#${id}`))).toContain(fact);
    expect(findAll(element, `#${id} tk-form`)).toEqual([]);
    find(element, `#${id} ha-icon-button.history`).click();
    await settle(element);
    const history = find(element, `#${id} tk-history`) as unknown as {
      collection: string;
      recordId: string;
    };
    expect([history.collection, history.recordId]).toEqual(record);
  });

  it.each([
    ["tank", { volume_litres: 65 }, "set_tank", { volume_litres: 65 }],
    ["water", { gh: 6 }, "set_water", { gh: 6 }],
    ["limits", { nitrogen_watch: 1 }, "set_rules", { nitrogen_watch: 1 }],
    ["notifications", { task_time: "08:00" }, "set_reminders", { task_time: "08:00" }],
    ["camera", { check_time: "" }, "set_camera", { check_time: null }],
    ["claude", { daily_time: "07:00" }, "set_claude", { daily_time: "07:00" }],
  ])("edits the %s settings in place and saves them", async (id, values, tool, args) => {
    const conn = connection();
    const element = await view(conn);
    let changes = 0;
    element.addEventListener(CHANGED, () => (changes += 1));
    await open(element, id);

    find(element, `#${id} button.edit`).click();
    await settle(element);
    expect(findAll(element, `#${id} dl`)).toEqual([]);
    expect(findAll(element, "tk-dialog")).toEqual([]);
    save(element, `#${id} tk-form`, values);
    await settle(element);

    expect(conn.last(tool).args).toEqual(args);
    expect(findAll(element, `#${id} tk-form`)).toEqual([]);
    expect(changes).toBe(1);
  });

  it("edits one group at a time, and Cancel puts the values back", async () => {
    const conn = connection();
    const element = await view(conn);
    await open(element, "tank");

    find(element, "#tank button.edit").click();
    await settle(element);
    find(element, "#tank button.cancel").click();
    await settle(element);

    expect(findAll(element, "#tank tk-form")).toEqual([]);
    expect(text(find(element, "#tank"))).toContain("Volume (litres) 60");
    expect(conn.types()).not.toContain("tankkeeper/set_tank");
  });

  it("closes the form without saving when nothing changed", async () => {
    const conn = connection();
    const element = await view(conn);
    await open(element, "water");

    find(element, "#water button.edit").click();
    await settle(element);
    save(element, "#water tk-form", {});
    await settle(element);

    expect(findAll(element, "#water tk-form")).toEqual([]);
    expect(conn.types()).not.toContain("tankkeeper/set_water");
  });

  it("keeps the form open with the error when saving fails", async () => {
    const conn = connection().fail("set_tank", "invalid", "Volume must be positive");
    const element = await view(conn);
    await open(element, "tank");

    find(element, "#tank button.edit").click();
    await settle(element);
    save(element, "#tank tk-form", { volume_litres: -1 });
    await settle(element);

    const form = find(element, "#tank tk-form") as unknown as { error: string };
    expect(form.error).toBe("Volume must be positive");
  });

  it("says what a camera check costs on the camera card", async () => {
    const element = await view();
    await open(element, "camera");

    expect(text(find(element, "#camera"))).toContain(
      "Each check sends the photo to Anthropic through the AI task entity",
    );
  });

  it("shows the model note, and the agent the chat uses when none is chosen", async () => {
    const element = await view(
      connection().on("get_claude", {
        ...claude,
        agent: null,
        chat_agent: "conversation.only_agent",
        model_note: "Choose the model in the Anthropic integration.",
      }),
    );
    await open(element, "claude");

    const card = text(find(element, "#claude"));
    expect(card).toContain("Choose the model in the Anthropic integration.");
    expect(card).toContain("Conversation agent TankKeeper chats through Not set");
    expect(card).toContain("Conversation agent the chat uses conversation.only_agent");
  });

  it("shows which agent the chat uses, read-only", async () => {
    const element = await view();
    await open(element, "claude");

    expect(text(find(element, "#claude"))).toContain(
      "Conversation agent the chat uses conversation.claude",
    );
    find(element, "#claude button.edit").click();
    await settle(element);
    const form = find(element, "#claude tk-form") as unknown as { fields: { name: string }[] };
    expect(form.fields.map((field) => field.name)).not.toContain("chat_agent");
  });

  it("shows the TankKeeper Cloud card under Claude only while the tank is linked", async () => {
    const unlinked = await view();
    await open(unlinked, "claude");
    expect(text(find(unlinked, "tk-cloud"))).toBe("");

    const settings = {
      credits: 500,
      spent_today: 0,
      daily_cap: 1000,
      has_card: false,
      top_up: { on: false, below: 1000, pack: 10, declined_at: null },
      choices: { daily_cap: [1000], top_up_below: [1000], packs: [] },
    };
    const linked = await view(connection().on("cloud_settings", settings));
    await open(linked, "claude");
    expect(text(find(linked, "tk-cloud"))).toContain("500 credits left");
  });
});

describe("tk-tank lights", () => {
  it("shows each light with its schedule, automation and a 30-day chart", async () => {
    const element = await view();
    await open(element, "lights");

    const lightText = text(find(element, "#lights"));
    expect(lightText).toContain("Chihiros WRGB II");
    expect(lightText).toContain("13:00 to 20:00, 60%, 30 min ramp");
    expect(lightText).toContain("Today 14:00 to 20:00");
    const link = find(element, "#lights a.automation");
    expect(link.getAttribute("href")).toBe("/config/automation/edit/tank_light");
    expect(find(element, "#lights svg.chart").getAttribute("aria-label")).toBe(
      "Light on and off, last 30 days",
    );
    find(element, "#lights ha-icon-button.history").click();
    await settle(element);
    const history = find(element, "#lights tk-history") as unknown as {
      collection: string;
      recordId: string;
    };
    expect([history.collection, history.recordId]).toEqual(["lights", "light1"]);
  });

  it("shows a light that needs helpers with what it should run, and its problems", async () => {
    const element = await view(
      connection([
        {
          ...light,
          needs_helpers: true,
          schedule: null,
          automation: null,
          problem: true,
          problems: ["Chihiros WRGB II needs an automation and helpers"],
        },
        {
          ...light,
          id: "light2",
          model: "Plug",
          state: null,
          brightness_pct: null,
          schedule: { on: null, off: null, brightness_pct: null, ramp_minutes: null },
          automation: { entity_id: "automation.plug", state: null, id: null },
        },
      ]),
    );
    await open(element, "lights");

    const first = text(find(element, "#lights [data-light=light1]"));
    expect(first).toContain("Needs helpers");
    expect(first).toContain("Should run 13:00 to 20:00, 60%");
    expect(findAll(element, "#lights [data-light=light1] .error").map(text)).toEqual([
      "Chihiros WRGB II needs an automation and helpers",
    ]);
    const second = text(find(element, "#lights [data-light=light2]"));
    expect(second).toContain("unknown");
    expect(second).toContain("? to ?");
    expect(second).toContain("automation.plug (missing)");
    expect(findAll(element, "#lights [data-light=light2] a.automation")).toEqual([]);
  });

  it("edits a light's schedule in place", async () => {
    const conn = connection();
    const element = await view(conn);
    await open(element, "lights");

    find(element, "#lights [data-light=light1] button.edit").click();
    await settle(element);
    save(element, "#lights [data-light=light1] tk-form", { on: "12:00", brightness_pct: 70 });
    await settle(element);

    expect(conn.last("set_light").args).toEqual({
      action: "update",
      light_id: "light1",
      on: "12:00",
      brightness_pct: 70,
    });
  });

  it("shows an empty state when there are no lights", async () => {
    const element = await view(connection([]));
    await open(element, "lights");

    expect(text(find(element, "#lights .empty"))).toContain("No lights yet");
  });
});

describe("tk-tank filters", () => {
  const withFilter = (): FakeConnection => connection().on("get_filter", filterInfo);

  it("adds the first filter with the suggested days", async () => {
    const conn = connection();
    const element = await view(conn);
    await open(element, "filters");

    expect(text(find(element, "#filters .empty"))).toContain("No filters yet.");
    find(element, "#filters .empty button.add").click();
    await settle(element);
    save(element, "tk-form.add", { name: "Fluval 307", type: "canister" });
    await settle(element);

    expect(conn.last("set_filter").args).toEqual({
      action: "add",
      name: "Fluval 307",
      type: "canister",
      inspect: { watch_days: 7, act_days: 14, note: expect.any(String) as string },
      service: { watch_days: 28, act_days: 56, note: expect.any(String) as string },
      fittings: [
        {
          name: "Spray bar",
          clean: { watch_days: 28, act_days: 42, note: expect.any(String) as string },
          cleaned: null,
        },
      ],
    });
  });

  it("shows each filter's care and its media in flow order", async () => {
    const element = await view(withFilter());
    await open(element, "filters");

    expect(text(find(element, "nav button[data-section=filters]"))).toBe("Filters 1");
    const card = find(element, "#filters [data-filter=efx]");
    expect(text(card)).toContain("canister · 1400 L/h · since 2026-11-21 · flow weaker");
    expect(text(card)).toContain("Under the cabinet");
    expect(text(find(card, "li[data-care=service]"))).toBe(
      "Service EFX 400, every 28 to 42 days: Due in 8 days",
    );
    expect(findAll(card, "tbody tr").map((row) => row.getAttribute("data-media"))).toEqual([
      "sponge",
      "carbon",
    ]);
    expect(findAll(find(card, "tr[data-media=sponge]"), "td").map(text).slice(0, 5)).toEqual([
      "Black sponge",
      "mechanical",
      "every 14 to 28 days",
      "never",
      "Clean Black sponge: 15 days overdue",
    ]);
  });

  it("says when biological media is left alone while the tank cycles", async () => {
    const element = await view(
      connection().on("get_filter", {
        ...filterInfo,
        cycling: true,
        filters: [{ ...efx, media: [] }],
      }),
    );
    await open(element, "filters");

    expect(text(find(element, "#filters"))).toContain("left alone while the tank cycles");
    expect(text(find(element, "#filters [data-filter=efx]"))).toContain("No media yet.");
  });

  it("records the filter care done and the flow", async () => {
    const conn = withFilter();
    const element = await view(conn);
    await open(element, "filters");

    find(element, "[data-filter=efx] button.record-care").click();
    await settle(element);
    const care = find(element, "tk-dialog.care tk-filter-care");
    find(care, "button.flow[data-flow=normal]").click();
    await settle(element);
    find(care, "button.save").click();
    await settle(element);

    expect(conn.last("record_filter_check").args).toEqual({
      filter_id: "efx",
      done: [{ care: "clean", media_id: "sponge" }],
      flow: "normal",
    });
    expect(findAll(element, "tk-dialog.care")).toEqual([]);
  });

  it("edits a filter's details and days", async () => {
    const conn = withFilter();
    const element = await view(conn);
    await open(element, "filters");

    await pick(element, "[data-filter=efx] .row", "edit");
    save(element, "tk-form.edit", { service_watch: 21 });
    await settle(element);

    expect(conn.last("set_filter").args).toEqual({
      action: "update",
      filter_id: "efx",
      service: { watch_days: 21, act_days: 42, note: null },
    });
  });

  it("adds, edits, moves and removes media, sending the whole list", async () => {
    const conn = withFilter();
    const element = await view(conn);
    await open(element, "filters");
    const sent = (): { id?: string; name: string; replace: unknown }[] =>
      (conn.last("set_filter").args as { media: { id?: string; name: string; replace: unknown }[] })
        .media;
    const ids = (): string[] => sent().map((media) => media.id ?? media.name);

    await pick(element, "[data-filter=efx] .row", "add-media");
    save(element, "tk-form.add-media", { name: "Ceramic", kind: "biological" });
    await settle(element);
    expect(ids()).toEqual(["sponge", "carbon", "Ceramic"]);

    await pick(element, "tr[data-media=carbon]", "edit-media");
    save(element, "tk-form.edit-media", { replace_act: 56 });
    await settle(element);
    expect(sent()[1]?.replace).toEqual({
      watch_days: 28,
      act_days: 56,
      note: "Replace every 4-6 weeks",
    });

    await pick(element, "tr[data-media=carbon]", "move-up");
    expect(ids()).toEqual(["carbon", "sponge"]);

    await pick(element, "tr[data-media=sponge]", "remove-media");
    expect(ids()).toEqual(["carbon"]);
  });

  it("shows fittings and adds, edits and removes them, sending the whole list", async () => {
    const conn = connection().on("get_filter", { ...filterInfo, filters: [efxWithSprayBar] });
    const element = await view(conn);
    await open(element, "filters");
    const sent = (): { id?: string; name: string; clean: unknown; cleaned: unknown }[] =>
      (
        conn.last("set_filter").args as {
          fittings: { id?: string; name: string; clean: unknown; cleaned: unknown }[];
        }
      ).fittings;

    expect(
      findAll(find(element, "tr[data-fitting=spray_bar]"), "td").map(text).slice(0, 3),
    ).toEqual(["Spray bar", "every 28 to 42 days", "Due today"]);
    expect(text(find(element, "[data-filter=efx] li[data-care=service]"))).toContain(
      "Service EFX 400",
    );
    expect(findAll(element, "[data-filter=efx] ul.care li")).toHaveLength(1);

    await pick(element, "[data-filter=efx] .row", "add-fitting");
    save(element, "tk-form.add-fitting", { name: "Intake strainer" });
    await settle(element);
    expect(sent().map((fitting) => fitting.id ?? fitting.name)).toEqual([
      "spray_bar",
      "Intake strainer",
    ]);
    expect(sent()[1]?.clean).toMatchObject({ watch_days: 28, act_days: 42 });

    await pick(element, "tr[data-fitting=spray_bar]", "edit-fitting");
    save(element, "tk-form.edit-fitting", { cleaned: "2026-12-13" });
    await settle(element);
    expect(sent()[0]?.cleaned).toBe("2026-12-13");

    await pick(element, "tr[data-fitting=spray_bar]", "remove-fitting");
    expect(sent()).toEqual([]);
  });

  it("saves nothing when a fitting's form changes nothing", async () => {
    const conn = connection().on("get_filter", { ...filterInfo, filters: [efxWithSprayBar] });
    const element = await view(conn);
    await open(element, "filters");

    await pick(element, "tr[data-fitting=spray_bar]", "edit-fitting");
    save(element, "tk-form.edit-fitting", {});
    await settle(element);

    expect(conn.types()).not.toContain("tankkeeper/set_filter");
  });

  it("shows a filter's history", async () => {
    const conn = withFilter();
    const element = await view(conn);
    await open(element, "filters");

    await pick(element, "[data-filter=efx] .row", "history");

    expect(conn.last("get_history").args).toMatchObject({
      collection: "filters",
      record_id: "efx",
    });
  });

  it("removes a filter", async () => {
    const conn = withFilter();
    const element = await view(conn);
    await open(element, "filters");

    await pick(element, "[data-filter=efx] .row", "remove");

    expect(conn.last("set_filter").args).toEqual({ action: "remove", filter_id: "efx" });
  });
});
