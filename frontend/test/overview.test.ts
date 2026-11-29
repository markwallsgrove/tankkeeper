import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TankkeeperApi } from "../src/api";
import { CHANGED, CHAT, GALLERY } from "../src/base";
import { CAMERA, CHAT as CHAT_ICON, CHECK, CLOSE, DOSE, SKIP, TEST } from "../src/buttons";
import "../src/views/overview";
import type { TkOverview } from "../src/views/overview";
import type { CameraInfo, ClaudeSettings, Light, PhotoCheck } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const status = {
  status: "watch",
  checked: "2026-11-26T09:00:00+00:00",
  rules: [
    {
      rule: "ammonia",
      level: "watch",
      reason: "Ammonia 3 ppm is over 2 ppm",
      action: "Change 30% of the water",
    },
    { rule: "nitrite", level: "on_course", reason: "Nitrite 0 ppm", action: null },
  ],
  stage: "cycling",
  settings: { nitrogen_watch: 2, nitrogen_act: 4 },
};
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
  proposals_waiting: 1,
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
  },
  {
    id: "t2",
    date: "2026-11-26",
    slot: "dose",
    time: "12:00",
    text: "Easy Green 1 ml",
    state: "complete",
    note: null,
  },
  {
    id: "t3",
    date: "2026-11-28",
    slot: "task",
    time: "09:00",
    text: "Trim plants",
    state: "open",
    note: null,
  },
];
const log = [
  { id: "l2", kind: "test", time: "2026-11-25T12:00:00+00:00", source: "tap", values: { ph: 7.6 } },
  {
    id: "l1",
    kind: "test",
    time: "2026-11-24T12:00:00+00:00",
    source: "tank",
    values: { ammonia: 3, ph: 7.2 },
  },
];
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
const proposal = {
  proposal_id: "p1",
  state: "pending",
  created: "2026-11-26T08:00:00+00:00",
  source: "mcp",
  summary: "Add the product <b>Excel</b>",
  reason: "Carbon for the plants",
  evidence: null,
  changes: [{ collection: "products", record_id: "x", before: null, after: { name: "Excel" } }],
  batch: false,
};

const claude: ClaudeSettings = {
  agent: "conversation.claude",
  ai_task: "ai_task.claude",
  review_on: [],
  comments: true,
  daily_time: null,
  daily_cap: 5,
  chat_agent: "conversation.claude",
  model_note: "",
};
const camera: CameraInfo = {
  camera: null,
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
const check: PhotoCheck = {
  id: "c9",
  time: "2026-11-26T10:00:00+00:00",
  reason: "manual",
  content_type: "image/jpeg",
  asked: true,
  summary: "Brown film on the plant leaves.",
  issue: true,
  suggestion: "Wipe the leaves and dose less.",
  seen: {},
  note: null,
  state: "open",
  proposal_ids: [],
  photo_url: null,
  embed: null,
  area: null,
  question: null,
  tiles: 0,
};

function connection(lights: Light[] = [light]): FakeConnection {
  return new FakeConnection()
    .on("get_status", status)
    .on("get_tank", tank)
    .on("get_plan", { start: "2026-11-26", end: "2026-12-03", tasks, reminders: {} })
    .on("get_log", { entries: log })
    .on("get_light", {
      today: "2026-11-26",
      lights,
      next_change: { time: "2026-11-26T20:00:00+00:00" },
    })
    .on("list_proposals", { proposals: [proposal] })
    .on("get_camera", camera)
    .on("get_claude", claude)
    .on("get_history", { history: [] })
    .on("skip_task", { applied: true })
    .on("complete_task", { applied: true })
    .on("accept_proposal", { state: "accepted" })
    .on("reject_proposal", { state: "declined" });
}

function icons(root: Element): (string | null)[][] {
  return findAll(root, "ha-icon-button").map((button) => [
    button.getAttribute("label"),
    (button as unknown as { path: string }).path,
  ]);
}

/** Open every history in the selector with its history button, then name each one. */
async function histories(element: TkOverview, selector: string): Promise<[string, string][]> {
  expect(findAll(element, `${selector} tk-history, ${selector} details`)).toEqual([]);
  for (const button of findAll(element, `${selector} ha-icon-button.history`)) {
    (button as HTMLElement).click();
  }
  await settle(element);
  return findAll(element, `${selector} tk-history`).map((item) => {
    const history = item as unknown as { collection: string; recordId: string };
    return [history.collection, history.recordId];
  });
}

function cogs(element: Element): (string | null)[] {
  return findAll(element, "ha-icon-button.settings").map((cog) => cog.getAttribute("label"));
}

async function view(conn: FakeConnection): Promise<TkOverview> {
  const element = mount<TkOverview>("tk-overview", { api: new TankkeeperApi(conn) });
  await settle(element);
  return element;
}

describe("tk-overview", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 26, 10));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the status, today's tasks, the charts and the next 7 days", async () => {
    const conn = connection();
    const element = await view(conn);

    expect(conn.last("get_plan").args).toEqual({ start: "2026-11-26", end: "2026-12-03" });
    expect(conn.last("get_light").args).toEqual({ days: 30 });
    expect(conn.last("list_proposals").args).toEqual({ state: "pending" });
    expect(conn.last("get_log").args).toEqual({ kind: "test", since: "2026-09-27", limit: 500 });

    const statusText = text(find(element, "#status"));
    expect(statusText).toContain("Watch");
    expect(text(find(element, ".page-head"))).toContain("Cycling");
    expect(statusText).toContain("Change 30% of the water");
    expect(findAll(element, "#today li").length).toBe(2);
    expect(icons(find(element, "#today"))).toEqual([
      ["Skip", SKIP],
      ["Complete", CHECK],
    ]);
    expect(text(find(element, "#today"))).toContain("complete");
    expect(find(element, "#cycle svg").getAttribute("aria-label")).toBe("Cycle");
    expect(findAll(element, "#cycle polyline").length).toBe(1);
    expect(
      findAll(element, "#parameters svg").map((chart) => chart.getAttribute("aria-label")),
    ).toEqual(["Ammonia (ppm)", "pH"]);
    expect(findAll(element, "#parameters polyline").length).toBe(2);
    expect(findAll(element, "#parameters circle.hollow").length).toBe(1);
    expect(findAll(element, "#parameters line.target").length).toBe(3);
    expect(text(find(element, "#parameters .muted"))).toBe(
      "No readings yet for: Nitrite (ppm), Nitrate (mg/l), KH (dKH), GH (dGH), Phosphate (mg/l), Temperature (°C)",
    );
    expect(text(find(element, "#week"))).toContain("Trim plants");
    expect(text(find(element, "#week"))).not.toContain("Test water");
    expect(findAll(element, "tk-camera").length).toBe(1);
  });

  it("leads with the day, then the status card tinted by its level", async () => {
    const element = await view(connection());

    expect(text(find(element, ".page-head h2"))).toBe("Today");
    expect(text(find(element, ".page-head .muted"))).toBe("Thursday 26 Nov · Cycling");
    const card = find(element, ".main #status");
    expect(card.classList.contains("watch")).toBe(true);
    expect(text(find(card, ".level"))).toBe("Watch");
    expect(text(find(card, ".checked"))).toMatch(/^Checked /);
    expect(text(card)).toContain("Ammonia 3 ppm is over 2 ppm");
    expect(text(card)).not.toContain("Nitrite 0 ppm");
  });

  it("shows a status that was never checked without a tint", async () => {
    const element = await view(
      connection().on("get_status", { ...status, status: null, checked: null, stage: null }),
    );

    const card = find(element, "#status");
    expect([...card.classList]).toEqual(["status"]);
    expect(text(find(card, ".level"))).toBe("Not checked yet");
    expect(findAll(card, ".checked")).toEqual([]);
    expect(text(find(element, ".page-head .muted"))).toBe("Thursday 26 Nov");
  });

  it("gives each task an icon for its kind and counts today's tasks", async () => {
    const element = await view(connection());

    expect(text(find(element, "#today h2"))).toBe("Tasks");
    expect(text(find(element, "#today .count"))).toBe("2 tasks");
    expect(
      findAll(element, "#today li .ico svg path").map((path) => path.getAttribute("d")),
    ).toEqual([TEST, DOSE]);
    expect(text(find(element, "#waiting .count"))).toBe("1");
  });

  it("counts what is waiting only when something is", async () => {
    const element = await view(connection().on("list_proposals", { proposals: [] }));

    expect(findAll(element, "#waiting .count")).toEqual([]);
    expect(text(find(element, "#waiting"))).toContain("Nothing is waiting for you");
  });

  it("shows a tile for each tested value beside the status, with the latest value and level", async () => {
    const element = await view(connection());

    const tiles = findAll(element, ".side #trends .tile");
    expect(tiles.map((tile) => tile.getAttribute("data-parameter"))).toEqual(["ammonia", "ph"]);
    const [ammonia, ph] = tiles;
    if (ammonia === undefined || ph === undefined) throw new Error("missing tiles");
    expect(text(find(ammonia, ".name"))).toBe("Ammonia");
    expect(text(find(ammonia, ".value"))).toBe("3 ppm");
    expect(text(find(ammonia, ".pill"))).toBe("Watch");
    expect(find(ammonia, ".pill").classList.contains("watch")).toBe(true);
    expect(text(find(ammonia, ".sub"))).toBe("Watch over 2 · 1 test");
    expect(findAll(ammonia, "svg.spark")).toHaveLength(1);
    expect(text(find(ph, ".value"))).toBe("7.2");
    expect(findAll(ph, ".pill")).toHaveLength(0);
    expect(text(find(ph, ".sub"))).toBe("1 test");
  });

  it("says when there are no tests yet, and links to every chart", async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    const element = await view(connection().on("get_log", { entries: [] }));

    expect(text(find(element, "#trends .empty"))).toBe("No tests yet");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    find(element, "#trends a.all").dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(scrolled.map((item) => item.id)).toEqual(["parameters"]);
    vi.restoreAllMocks();
  });

  it("shows the latest photo beside the status and opens the gallery from it", async () => {
    const latest = { ...check, photo_url: "/api/tankkeeper/photo/c9" };
    const element = await view(
      connection().on("get_camera", { ...camera, camera: "camera.tank", latest }),
    );
    const opened: boolean[] = [];
    element.addEventListener(GALLERY, (event) =>
      opened.push((event as CustomEvent<boolean>).detail),
    );

    const photo = find(element, ".side #photo");
    expect(find(photo, "img").getAttribute("src")).toBe("/api/tankkeeper/photo/c9");
    expect(text(photo)).toContain("Brown film on the plant leaves.");
    find(photo, "button.open").click();
    expect(opened).toEqual([true]);
  });

  it("has no photo card without a camera or a photo", async () => {
    expect(findAll(await view(connection()), "#photo")).toEqual([]);
    const noPhoto = await view(
      connection().on("get_camera", {
        ...camera,
        camera: "camera.tank",
        latest: { ...check, photo_url: null, summary: null },
      }),
    );
    expect(text(find(noPhoto, "#photo"))).toContain("The latest check kept no photo");
  });

  it("skips and completes today's tasks", async () => {
    const conn = connection();
    const element = await view(conn);
    let changes = 0;
    document.body.addEventListener("tk-changed", () => (changes += 1));

    find(element, "#today ha-icon-button.skip").click();
    await settle(element);
    expect(conn.last("skip_task").args).toEqual({ task_id: "t1" });

    find(element, "#today ha-icon-button.complete").click();
    await settle(element);
    expect(conn.last("complete_task").args).toEqual({ task_id: "t1" });
    expect(changes).toBe(2);
  });

  it("shows the tank, the water and the rule limits read-only, each with history", async () => {
    const element = await view(connection());

    expect(findAll(element, "tk-form")).toEqual([]);
    expect(text(find(element, "#tank"))).toContain("Volume (litres) 60");
    expect(text(find(element, "#tank"))).toContain("Notes Not set");
    expect(text(find(element, "#water"))).toContain("pH 7.4");
    expect(text(find(element, "#water"))).toContain("GH (dGH) Not set");
    expect(text(find(element, "#rules"))).toContain("Ammonia or nitrite Watch above (ppm) 2");
    expect(await histories(element, "#tank")).toEqual([["tank", "tank"]]);
    expect(await histories(element, "#water")).toEqual([["water", "water"]]);
    expect(await histories(element, "#rules")).toEqual([["settings", "rules"]]);
  });

  it("has no cog on the settings cards, as the panel has one for all settings", async () => {
    const element = await view(connection());

    expect(cogs(element)).toEqual([]);
    expect(findAll(element, "#tank h2, #water h2, #light h2, #rules h2").length).toBe(4);
  });

  it("shows a tank without water values", async () => {
    const element = await view(connection().on("get_tank", { ...tank, water: null }));

    expect(text(find(element, "#water"))).toContain("pH Not set");
    expect(findAll(element, "#parameters [data-parameter=ph] line.target")).toEqual([]);
  });

  it("has no empty list when every parameter has readings", async () => {
    const values = {
      ammonia: 0,
      nitrite: 0,
      nitrate: 10,
      ph: 7,
      kh: 4,
      gh: 6,
      phosphate: 0.5,
      temperature_c: 24,
    };
    const entries = [
      { id: "l9", kind: "test", time: "2026-11-25T12:00:00+00:00", source: "tank", values },
    ];
    const element = await view(connection().on("get_log", { entries }));

    expect(findAll(element, "#parameters [data-parameter]").length).toBe(8);
    expect(text(find(element, "#parameters"))).not.toContain("No readings yet");
  });

  it("lists every parameter when there are no readings", async () => {
    const element = await view(connection().on("get_log", { entries: [] }));

    expect(findAll(element, "#parameters svg")).toEqual([]);
    expect(text(find(element, "#parameters"))).toContain(
      "No readings yet for: Ammonia (ppm), Nitrite (ppm), Nitrate (mg/l), pH",
    );
  });

  it("shows the lights with their schedule and a 30-day chart, read-only", async () => {
    const element = await view(connection());

    const lightText = text(find(element, "#light"));
    expect(lightText).toContain("Chihiros WRGB II");
    expect(lightText).toContain("13:00 to 20:00, 60%, 30 min ramp");
    expect(lightText).toContain("Today 14:00 to 20:00");
    expect(lightText).not.toContain("false");
    const link = find(element, "#light a.automation");
    expect(link.getAttribute("href")).toBe("/config/automation/edit/tank_light");
    expect(text(link)).toBe("automation.tank_light");
    expect(findAll(element, "#light .error")).toEqual([]);
    expect(find(element, "#light svg").getAttribute("aria-label")).toBe(
      "Light on and off, last 30 days",
    );
    expect(findAll(element, "#light tk-form, #light button")).toEqual([]);
    expect(await histories(element, "#light")).toEqual([["lights", "light1"]]);
  });

  it("shows a light that needs helpers with what it should run", async () => {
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
          brightness_pct: null,
          needs_helpers: true,
          schedule: null,
          automation: null,
          problem: true,
          problems: [],
        },
      ]),
    );
    const lightText = text(find(element, "#light"));
    expect(lightText).toContain("Needs helpers");
    expect(lightText).toContain("Should run 13:00 to 20:00, 60%");
    expect(text(find(element, '#light [data-light="light2"]'))).toContain(
      "Should run 13:00 to 20:00 Today",
    );
    expect(findAll(element, "#light a.automation")).toEqual([]);
    expect(findAll(element, "#light .error").map(text)).toEqual([
      "Chihiros WRGB II needs an automation and helpers",
    ]);
  });

  it("shows the light card when there are no lights", async () => {
    const element = await view(connection([]));
    expect(text(find(element, "#light"))).toContain("No lights yet");
    expect(findAll(element, "#light li")).toEqual([]);
  });

  it("accepts, rejects and discusses what is waiting", async () => {
    const conn = connection();
    const element = await view(conn);
    expect(findAll(element, "#waiting b")).toEqual([]);
    expect(text(find(element, "#waiting"))).toContain("Add the product <b>Excel</b>");
    expect(text(find(element, "#waiting"))).toContain("Added to products");
    expect(icons(find(element, "#waiting"))).toEqual([
      ["Discuss", CHAT_ICON],
      ["Reject", CLOSE],
      ["Accept", CHECK],
    ]);

    find(element, "#waiting ha-icon-button.accept").click();
    await settle(element);
    expect(conn.sent).toContainEqual({ type: "tankkeeper/accept_proposal", proposal_id: "p1" });

    find(element, "#waiting ha-icon-button.reject").click();
    await settle(element);
    expect(conn.sent).toContainEqual({ type: "tankkeeper/reject_proposal", proposal_id: "p1" });

    const starts: unknown[] = [];
    element.addEventListener(CHAT, (event) => starts.push((event as CustomEvent).detail));
    find(element, "#waiting ha-icon-button.discuss").click();
    expect(starts).toEqual([{ kind: "proposal", id: "p1" }]);
  });

  it("shows when nothing is waiting and when there are no tasks today", async () => {
    const conn = connection()
      .on("list_proposals", { proposals: [] })
      .on("get_plan", { start: "2026-11-26", end: "2026-12-03", tasks: [], reminders: {} })
      .on("get_status", { ...status, status: null, stage: null, rules: [] });
    const element = await view(conn);
    expect(text(find(element, "#waiting"))).toContain("Nothing is waiting for you");
    expect(text(find(element, "#today"))).toContain("No tasks today");
    expect(text(find(element, "#week"))).toContain("No tasks");
    expect(text(find(element, "#status"))).toContain("Not checked yet");
  });

  it("shows lights and tasks with missing details", async () => {
    const conn = connection()
      .on("get_light", {
        today: "2026-11-26",
        lights: [
          {
            ...light,
            state: null,
            schedule: { on: null, off: null, brightness_pct: null, ramp_minutes: null },
            automation: { entity_id: "automation.tank_light", state: null, id: null },
            problem: true,
            problems: [
              "Chihiros WRGB II did not turn on at 13:00",
              "automation.tank_light is missing",
            ],
          },
        ],
        next_change: null,
      })
      .on("get_plan", {
        start: "2026-11-26",
        end: "2026-12-03",
        tasks: [
          { ...tasks[0], time: null, state: "skip" },
          { ...tasks[2], time: null },
        ],
        reminders: {},
      })
      .on("get_status", {
        ...status,
        stage: "cycled",
        rules: [{ rule: "test", level: "act", reason: "No test for 4 days", action: null }],
      });
    const element = await view(conn);
    const lightText = text(find(element, "#light"));
    expect(lightText).toContain("unknown");
    expect(lightText).toContain("? to ? Automation");
    expect(findAll(element, "#light a.automation")).toEqual([]);
    expect(lightText).toContain("automation.tank_light (missing)");
    expect(findAll(element, "#light .error").map(text)).toEqual([
      "Chihiros WRGB II did not turn on at 13:00",
      "automation.tank_light is missing",
    ]);
    expect(lightText).not.toContain("Next change");
    expect(text(find(element, "#today"))).toContain("Test water skip");
    expect(text(find(element, "#week"))).toContain("2026-11-28 Trim plants");
    expect(text(find(element, "#status"))).toContain("Act No test for 4 days");
    expect(text(find(element, ".page-head"))).toContain("Cycled");
  });

  it("shows why it cannot load", async () => {
    const element = await view(
      connection().fail("get_status", "not_loaded", "TankKeeper is not loaded"),
    );
    expect(find(element, ".error").textContent).toBe("TankKeeper is not loaded");
  });

  it("shows an error when an action fails", async () => {
    const conn = connection().fail("accept_proposal", "invalid_input", "Already decided");
    const element = await view(conn);
    find(element, "#waiting ha-icon-button.accept").click();
    await settle(element);
    expect(find(element, ".error").textContent).toBe("Already decided");
  });

  describe("Analyse tank now", () => {
    const withCamera = (lights: Light[] = [light]): FakeConnection =>
      connection(lights).on("get_camera", { ...camera, camera: "camera.tank" });

    function analyse(element: TkOverview): HTMLButtonElement {
      return find(element, "#analyse button.analyse") as HTMLButtonElement;
    }

    it("is hidden while no camera is set", async () => {
      const element = await view(connection());
      expect(findAll(element, "#analyse")).toEqual([]);
    });

    it("has an icon and says what a check costs", async () => {
      const element = await view(withCamera());
      const button = analyse(element);
      expect(button.disabled).toBe(false);
      expect(button.textContent.trim()).toBe("Analyse tank now");
      expect(button.querySelector("svg.icon path")?.getAttribute("d")).toBe(CAMERA);
      expect(text(find(element, "#analyse .cost"))).toContain(
        "Each check uses paid Anthropic API usage and counts toward Claude's daily cap of 5",
      );
      expect(findAll(element, "#analyse .reason, #analyse .no-ai-task")).toEqual([]);
    });

    it("is disabled, with the reason, while every light is off", async () => {
      const off = [
        { ...light, state: "off" },
        { ...light, id: "light2", state: null },
      ];
      const element = await view(withCamera(off));
      expect(analyse(element).disabled).toBe(true);
      expect(find(element, "#analyse .reason").textContent).toBe(
        "Every light is off, so the camera sees nothing.",
      );
    });

    it("can check with no lights, and with one light on", async () => {
      expect(analyse(await view(withCamera([]))).disabled).toBe(false);
      const element = await view(withCamera([{ ...light, state: "off" }, light]));
      expect(analyse(element).disabled).toBe(false);
    });

    it("is disabled, with the reason, while a check runs, then shows the result", async () => {
      let finish: (value: PhotoCheck) => void = () => undefined;
      const conn = withCamera().on(
        "check_now",
        () => new Promise<PhotoCheck>((resolve) => (finish = resolve)),
      );
      const element = await view(conn);
      let changed = 0;
      element.addEventListener(CHANGED, () => (changed += 1));
      analyse(element).click();
      await settle(element);

      expect(analyse(element).disabled).toBe(true);
      expect(find(element, "#analyse .reason").textContent).toBe("A check is running.");
      expect(findAll(element, "#analyse .result")).toEqual([]);

      finish(check);
      await settle(element);

      expect(analyse(element).disabled).toBe(false);
      expect(findAll(element, "#analyse .reason")).toEqual([]);
      const result = text(find(element, "#analyse .result"));
      expect(result).toContain("Issue found");
      expect(result).toContain("Brown film on the plant leaves.");
      expect(result).toContain("Suggested: Wipe the leaves and dose less.");
      expect(changed).toBe(1);
    });

    it("says when Claude found no issue, and why Claude did not look", async () => {
      const quiet = { ...check, issue: false, suggestion: null, summary: "All clear." };
      const element = await view(withCamera().on("check_now", quiet));
      analyse(element).click();
      await settle(element);
      expect(text(find(element, "#analyse .result"))).toContain("No issue found");
      expect(text(find(element, "#analyse .result"))).not.toContain("Suggested");

      const unasked = {
        ...check,
        asked: false,
        issue: false,
        summary: null,
        suggestion: null,
        note: "No comment: the daily cap of 5 is reached.",
      };
      element.api = new TankkeeperApi(withCamera().on("check_now", unasked));
      await settle(element);
      analyse(element).click();
      await settle(element);
      const result = text(find(element, "#analyse .result"));
      expect(result).toContain("No comment: the daily cap of 5 is reached.");
      expect(result).not.toContain("issue found");
    });

    it("links to the check in the Camera section", async () => {
      const scrolled: Element[] = [];
      vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
        scrolled.push(this);
      });
      const element = await view(withCamera().on("check_now", check));
      analyse(element).click();
      await settle(element);

      const link = find(element, "#analyse a.camera-link");
      expect(link.textContent).toBe("See it in the Camera section");
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      link.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(true);
      expect(scrolled.map((item) => item.tagName)).toEqual(["TK-CAMERA"]);
      vi.restoreAllMocks();
    });

    it("says when no AI task entity is set", async () => {
      const element = await view(withCamera().on("get_claude", { ...claude, ai_task: null }));
      expect(analyse(element).disabled).toBe(false);
      expect(text(find(element, "#analyse .no-ai-task"))).toBe(
        "No AI task entity is set, so a check takes a photo but Claude does not look at it.",
      );
    });

    it("shows why a check failed", async () => {
      const conn = withCamera().fail("check_now", "lights_off", "Every tank light is off");
      const element = await view(conn);
      analyse(element).click();
      await settle(element);
      expect(find(element, ".error").textContent).toBe("Every tank light is off");
      expect(findAll(element, "#analyse .result")).toEqual([]);
    });
  });
});
