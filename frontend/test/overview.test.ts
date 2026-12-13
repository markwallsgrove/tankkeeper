import { mdiCheckboxMarkedCircleOutline } from "@mdi/js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TankkeeperApi } from "../src/api";
import { CHAT, PAGE, RECORD } from "../src/base";
import { CHAT as CHAT_ICON, CHECK, CLOSE, DOSE, TEST } from "../src/buttons";
import "../src/views/overview";
import { readingChange, type TkOverview } from "../src/views/overview";
import type {
  CameraInfo,
  CareItem,
  ClaudeSettings,
  Light,
  LogEntry,
  PhotoCheck,
  RecordRequest,
} from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";
import { efx, efxWithSprayBar, filterInfo } from "./filter-fixture";

const status = {
  status: "watch",
  checked: "2026-11-26T09:00:00+00:00",
  rules: [
    {
      rule: "ammonia",
      level: "watch",
      reason: "Ammonia 3 ppm is over 2 ppm",
      action: "Change 30% of the water",
      reading: { value: 3, unit: "ppm", watch: 2, act: 4, bound: "max", day: "25 Nov" },
    },
    { rule: "nitrite", level: "on_course", reason: "Nitrite 0 ppm", action: null, reading: null },
  ],
  check_in: null,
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
    dose: null,
  },
  {
    id: "t2",
    date: "2026-11-26",
    slot: "dose",
    time: "12:00",
    text: "Easy Green 1 ml",
    state: "complete",
    note: null,
    dose: null,
  },
  {
    id: "t3",
    date: "2026-11-28",
    slot: "task",
    time: "09:00",
    text: "Trim plants",
    state: "open",
    note: null,
    dose: null,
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
  trend: null,
  trends: {},
  trend_days: 0,
  statuses: {},
};

function connection(lights: Light[] = [light]): FakeConnection {
  return new FakeConnection()
    .on("list_away", { away: [], away_today: null })
    .on("get_status", status)
    .on("get_tank", tank)
    .on("get_plan", { start: "2026-11-26", end: "2026-12-03", tasks, reminders: {} })
    .on("get_log", { entries: log })
    .on("get_filter", { today: "2026-11-26", cycling: false, filters: [] })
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
    .on("record_filter_check", { recorded: true })
    .on("accept_proposal", { state: "accepted" })
    .on("reject_proposal", { state: "declined" });
}

function icons(root: Element): (string | null)[][] {
  return findAll(root, "ha-icon-button").map((button) => [
    button.getAttribute("label"),
    (button as unknown as { path: string }).path,
  ]);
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
    expect(conn.last("list_proposals").args).toEqual({ state: "pending" });
    expect(conn.last("get_log").args).toEqual({ kind: "test", since: "2026-09-27", limit: 500 });

    const statusText = text(find(element, "#status"));
    expect(statusText).toContain("Why it needs watching");
    expect(statusText).toContain("Change 30% of the water");
    expect(findAll(element, "#today li").length).toBe(2);
    expect(icons(find(element, "#today"))).toEqual([]);
    expect(findAll(element, "#today button").map(text)).toEqual(["Skip", "Log"]);
    expect(text(find(element, "#today"))).toContain("complete");
    expect(
      findAll(element, "#cycle .lane").map((lane) => lane.getAttribute("data-parameter")),
    ).toEqual(["ammonia", "nitrite", "nitrate"]);
    expect(findAll(element, "#cycle svg").map((chart) => chart.getAttribute("aria-label"))).toEqual(
      ["Ammonia (ppm)"],
    );
    expect(text(find(element, "#cycle [data-parameter=ammonia] .limit"))).toBe("Watch over 2");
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
    expect(text(find(element, "#week"))).not.toContain("Test water");
    expect(findAll(element, "#week .day").map(text)).toEqual([
      "Sat 28 Nov 1 task Trim plants 09:00",
    ]);
    expect(find(element, "#week .day .ico svg path").getAttribute("d")).toBe(
      mdiCheckboxMarkedCircleOutline,
    );
    expect(findAll(element, "tk-camera").length).toBe(1);
  });

  it("leads with the status card, tinted by its level, with the problems first", async () => {
    const element = await view(connection());

    expect(findAll(element, "section")[0]?.id).toBe("status");
    expect(findAll(element, ".page-head")).toEqual([]);
    const card = find(element, "#status");
    expect(card.classList.contains("watch")).toBe(true);
    expect(findAll(card, ".head, .level, .checked, .day")).toEqual([]);
    const why = find(card, ".why");
    expect(text(find(why, ".eyebrow"))).toBe("Why it needs watching");
    expect(text(find(why, ".lead"))).toBe("1 check is close to its limit.");
    const row = find(why, "li[data-rule=ammonia]");
    expect(text(find(row, ".name"))).toBe("Ammonia");
    expect(text(find(row, ".val"))).toBe("3 ppm");
    expect(find(row, ".badge").classList.contains("worse")).toBe(true);
    expect(find(row, ".meter i").getAttribute("style")).toBe("width:75%");
    expect(findAll(row, ".sub").map(text)).toEqual([
      "Over 2 ppm · Act over 4 ppm · tested 25 Nov",
      "Change 30% of the water",
    ]);
    expect(findAll(why, "li").length).toBe(1);
  });

  it("shows the checks on course on asking, and hides them again", async () => {
    const element = await view(connection());

    const more = find(element, "#status .why button.more");
    expect(text(more)).toBe("Show 1 check on course");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    more.click();
    await settle(element);
    expect(findAll(element, "#status .why li").map((row) => row.getAttribute("data-rule"))).toEqual(
      ["ammonia", "nitrite"],
    );
    expect(text(find(element, "#status .why li[data-rule=nitrite] .sub"))).toBe("Nitrite 0 ppm");
    expect(text(find(element, "#status .why button.more"))).toBe("Hide checks on course");
    find(element, "#status .why button.more").click();
    await settle(element);
    expect(findAll(element, "#status .why li").length).toBe(1);
  });

  it("puts the worst problem first and counts what failed", async () => {
    const element = await view(
      connection().on("get_status", {
        ...status,
        status: "act",
        rules: [
          ...status.rules,
          {
            rule: "ph",
            level: "act",
            reason: "pH 6.2 on 25 Nov is under 6.5.",
            action: "Change 20-25% of the water.",
            reading: { value: 6.2, unit: "", watch: 7, act: 6.5, bound: "min", day: "25 Nov" },
          },
        ],
      }),
    );

    const why = find(element, "#status .why");
    expect(text(find(why, ".eyebrow"))).toBe("Why you need to act");
    expect(text(find(why, ".lead"))).toBe("1 check failed, 1 is close.");
    expect(findAll(why, "li").map((row) => row.getAttribute("data-rule"))).toEqual([
      "ph",
      "ammonia",
    ]);
    const ph = find(why, "li[data-rule=ph]");
    expect(find(ph, ".badge").classList.contains("outside")).toBe(true);
    expect(findAll(ph, ".meter")).toEqual([]);
    expect(text(find(ph, ".sub"))).toBe("Under 6.5 · tested 25 Nov");
  });

  it("acknowledges the newest water test and shows how each value moved", async () => {
    const element = await view(
      connection().on("get_status", {
        ...status,
        status: "on_course",
        rules: [
          {
            rule: "ph",
            level: "on_course",
            reason: "pH 7 on 26 Nov is at or above 7.",
            action: null,
            reading: { value: 7, unit: "", watch: 7, act: 6.5, bound: "min", day: "26 Nov" },
          },
        ],
        check_in: {
          time: "2026-11-24T20:38:00",
          before: "watch",
          after: "on_course",
          values: [
            { name: "ph", before: 6.5, after: 7 },
            { name: "nitrate", before: null, after: 10 },
            { name: "ammonia", before: 0.5, after: 1 },
            { name: "kh", before: 4, after: 4 },
          ],
          rules: [],
        },
      }),
    );

    const block = find(element, "#status .check-in");
    expect(text(find(block, ".eyebrow"))).toBe("Since your water test at 20:38 on 24 Nov");
    expect(text(find(block, ".lead"))).toBe("The status changed from Watch to On course.");
    expect(find(block, ".lead .lvl").classList.contains("on_course")).toBe(true);
    const rows = findAll(block, "li.check");
    expect(rows.map((row) => text(find(row, ".name")))).toEqual(["pH", "Nitrate", "Ammonia", "KH"]);
    expect(rows.map((row) => text(find(row, ".val")))).toEqual(["7", "10 mg/l", "1 ppm", "4 dKH"]);
    expect(rows.map((row) => text(find(row, ".sub")))).toEqual([
      "Up from 6.5",
      "First test",
      "Up from 0.5 ppm",
      "No change",
    ]);
    expect(rows.map((row) => find(row, ".badge").classList[1])).toEqual([
      "better",
      "steady",
      "worse",
      "steady",
    ]);
    expect(text(find(block, ".key"))).toBe("Better Steady Worse, inside limit Outside limit");
    const why = find(element, "#status .why");
    expect(text(find(why, ".eyebrow"))).toBe("Why it is on course");
    expect(text(find(why, ".lead"))).toBe("All 1 check passes.");
    expect(text(find(why, "li .sub"))).toBe("At or above 7 · tested 26 Nov");
  });

  it("says when a water test left the status as it was", async () => {
    const element = await view(
      connection().on("get_status", {
        ...status,
        check_in: {
          time: "2026-11-26T09:00:00+00:00",
          before: "watch",
          after: "watch",
          values: [{ name: "kh", before: 4, after: 5 }],
          rules: [{ rule: "light", before: null, after: "watch", reason: "A light is off." }],
        },
      }),
    );

    expect(text(find(element, "#status .check-in .lead"))).toBe("The status stayed Watch.");
  });

  it("lists the first checks on course, and the rest on asking", async () => {
    const reasons = ["Ammonia ok", "Nitrite ok", "pH ok", "Cycle ok", "Tests ok", "Doses ok"];
    const element = await view(
      connection().on("get_status", {
        ...status,
        status: "on_course",
        rules: reasons.map((reason) => ({
          rule: "ph",
          level: "on_course",
          reason,
          action: null,
          reading: null,
        })),
      }),
    );

    expect(findAll(element, "#status .why li .sub").map(text)).toEqual(reasons.slice(0, 4));
    expect(text(find(element, "#status .why .lead"))).toBe("4 of 6 checks shown, all passing.");
    expect(text(find(element, "#status .why button.more"))).toBe("Show 2 more checks");
    find(element, "#status .why button.more").click();
    await settle(element);
    expect(findAll(element, "#status .why li .sub").map(text)).toEqual(reasons);
    expect(text(find(element, "#status .why button.more"))).toBe("Show fewer checks");
  });

  it("shows a status that was never checked without a tint", async () => {
    const element = await view(
      connection().on("get_status", {
        ...status,
        status: null,
        checked: null,
        stage: null,
        rules: [],
      }),
    );

    const card = find(element, "#status");
    expect([...card.classList]).toEqual(["status"]);
    expect(text(find(card, ".eyebrow"))).toBe("Not checked yet");
    expect(text(find(card, ".lead"))).toBe("No check has a result yet.");
    expect(findAll(card, "button.more, .check-in")).toEqual([]);
  });

  it("gives each task an icon for its kind and counts today's tasks", async () => {
    const element = await view(connection());

    expect(text(find(element, "#today h2"))).toBe("Tasks today");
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

  it("shows a tile for each tested value, with the latest value and level", async () => {
    const element = await view(connection());

    const tiles = findAll(element, "#trends .tile");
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

  it("shows the latest test against the one before, with Claude's write-up, and links to the log", async () => {
    const entries: LogEntry[] = [
      {
        id: "t2",
        kind: "test",
        time: "2026-11-26T09:12:00+00:00",
        source: "tank",
        values: { ammonia: 0.25, nitrite: 1, ph: 7.2 },
        review: "The cycle has reached its second stage.",
      },
      {
        id: "t1",
        kind: "test",
        time: "2026-11-24T09:00:00+00:00",
        source: "tank",
        values: { ammonia: 1, ph: 7.2 },
      },
    ];
    const element = await view(connection().on("get_log", { entries }));

    const section = find(element, "#latest-test");
    expect(text(find(section, ".sec-head .muted"))).toBe(
      "Tank test · 2026-11-26 09:12 · Open in log",
    );
    const readings = findAll(section, ".reading");
    expect(readings.map((reading) => text(reading))).toEqual([
      "Ammonia 0.25 ppm ↓ from 1",
      "Nitrite 1 ppm",
      "pH 7.2 same",
    ]);
    expect(readings[0]?.classList.contains("watch")).toBe(true);
    expect(text(find(section, ".meaning"))).toBe(
      "What it means · Claude The cycle has reached its second stage.",
    );
    const pages: string[] = [];
    element.addEventListener(PAGE, (event) => pages.push((event as CustomEvent<string>).detail));
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    find(section, "a.all").dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(pages).toEqual(["log"]);
  });

  it("shows the latest test without a write-up until Claude reviews it, and no section before a test", async () => {
    const entries: LogEntry[] = [
      {
        id: "t1",
        kind: "test",
        time: "2026-11-26T09:00:00+00:00",
        source: "tap",
        values: { ph: 7.6 },
      },
    ];
    const element = await view(connection().on("get_log", { entries }));
    expect(text(find(element, "#latest-test .sec-head .muted"))).toContain("Tap test");
    expect(findAll(element, "#latest-test .meaning")).toHaveLength(0);

    const empty = await view(connection().on("get_log", { entries: [] }));
    expect(findAll(empty, "#latest-test")).toHaveLength(0);
  });

  it("says how a reading moved since the test before", () => {
    const reading = { key: "ph", name: "pH", unit: "", level: null } as const;
    expect(readingChange({ ...reading, value: 7, previous: null })).toBe("");
    expect(readingChange({ ...reading, value: 7, previous: 7 })).toBe("same");
    expect(readingChange({ ...reading, value: 7.4, previous: 7 })).toBe("↑ from 7");
    expect(readingChange({ ...reading, value: 6.8, previous: 7 })).toBe("↓ from 7");
  });

  it("says when there are no tests yet, and links to every chart", async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    const element = await view(connection().on("get_log", { entries: [] }));

    expect(text(find(element, "#trends .empty"))).toBe("No tests yet");
    expect(text(find(element, "#cycle"))).toBe("Cycle No readings yet");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    find(element, "#trends a.all").dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(scrolled.map((item) => item.id)).toEqual(["parameters"]);
    vi.restoreAllMocks();
  });

  it("leaves the latest photo to the Camera section", async () => {
    const latest = { ...check, photo_url: "/api/tankkeeper/photo/c9" };
    const element = await view(
      connection().on("get_camera", { ...camera, camera: "camera.tank", latest }),
    );

    expect(findAll(element, "#photo")).toEqual([]);
    expect(findAll(element, "tk-camera")).toHaveLength(1);
  });

  it("puts today's tasks beside what is waiting under the status, then the filter beside the next 7 days", async () => {
    const element = await view(connection().on("get_filter", filterInfo));

    expect(findAll(element, ".now > section").map((item) => item.id)).toEqual(["today", "waiting"]);
    expect(findAll(element, ".pair > section").map((item) => item.id)).toEqual(["filters", "week"]);
  });

  it("draws a held job as an empty bar", async () => {
    const [sponge, service, carbon] = efx.care as [CareItem, CareItem, CareItem];
    const care = [sponge, service, { ...carbon, due: "held" as const }];
    const element = await view(
      connection().on("get_filter", { ...filterInfo, filters: [{ ...efx, care }] }),
    );

    expect(findAll(element, "li[data-care='replace:carbon'] .bar span")).toEqual([]);
    expect(findAll(element, "li[data-care='service:'] .bar span")).toHaveLength(1);
  });

  it("shows a date tile for the next job, a summary beside it and a bar for each other job", async () => {
    expect(findAll(await view(connection()), "#filters")).toEqual([]);
    const element = await view(connection().on("get_filter", filterInfo));

    const card = find(element, "#filters [data-filter=efx]");
    expect(findAll(card, "svg.ring")).toEqual([]);
    expect(text(find(card, ".next"))).toBe("EFX 400 Clean Black sponge 15 days late");
    expect(find(card, ".next .chip").getAttribute("class")).toBe("chip late");
    const tile = find(card, ".due-date");
    expect(tile.getAttribute("class")).toBe("due-date late");
    expect(findAll(tile, "span").map(text)).toEqual(["Sat", "5", "Dec"]);
    expect(tile.getAttribute("aria-label")).toBe(
      "Clean Black sponge: 15 days overdue · since Sat 5 Dec",
    );
    expect(findAll(card, ".summary dt").map(text)).toEqual([
      "This week",
      "Next service",
      "Media",
      "Flow",
    ]);
    expect(findAll(card, ".summary dd").map(text)).toEqual([
      "Nothing due",
      "Mon 28 Dec",
      "2",
      "Weaker at the last check",
    ]);
    expect(findAll(card, "li[data-care]").map((row) => row.getAttribute("data-care"))).toEqual([
      "service:",
      "replace:carbon",
    ]);
    const service = find(card, "li[data-care='service:']");
    expect(text(service)).toBe("Service the filter Due in 8 days · Mon 28 Dec");
    expect(find(service, ".bar").getAttribute("class")).toBe("bar ok");
    expect(find(service, ".bar span").getAttribute("style")).toBe("width: 71%");
  });

  it("counts the jobs this week and puts held jobs last", async () => {
    const [sponge, service, carbon] = efx.care as [CareItem, CareItem, CareItem];
    const care = [
      { ...carbon, due: "held" as const },
      { ...sponge, days: 11, due_on: "2026-12-23", due: "ok" as const },
      {
        ...service,
        care: "inspect" as const,
        text: "Inspect EFX 400",
        days: 22,
        due_on: "2026-12-26",
      },
    ];
    const element = await view(
      connection().on("get_filter", { ...filterInfo, filters: [{ ...efx, care, flow: null }] }),
    );

    const card = find(element, "#filters [data-filter=efx]");
    expect(findAll(find(card, ".due-date"), "span").map(text)).toEqual(["Wed", "23", "Dec"]);
    expect(find(card, ".due-date").getAttribute("class")).toBe("due-date ok");
    expect(text(find(card, ".next"))).toBe("EFX 400 Clean Black sponge In 3 days");
    expect(findAll(card, ".summary dt").map(text)).toEqual(["This week", "Media"]);
    expect(findAll(card, ".summary dd").map(text)).toEqual(["1 job · Sat 26 Dec", "2 · 1 on hold"]);
    expect(findAll(card, "li[data-care]").map(text)).toEqual([
      "Inspect the filter Due in 6 days · Sat 26 Dec",
      "Replace Carbon bag On hold while cycling",
    ]);
    expect(find(card, "li[data-care='replace:carbon'] .bar").getAttribute("class")).toBe(
      "bar held",
    );
  });

  it("counts every job due this week", async () => {
    const [sponge, service, carbon] = efx.care as [CareItem, CareItem, CareItem];
    const care = [
      sponge,
      { ...service, days: 24, due_on: "2026-12-24" },
      { ...carbon, days: 23, due_on: "2026-12-25" },
    ];
    const element = await view(
      connection().on("get_filter", { ...filterInfo, filters: [{ ...efx, care }] }),
    );

    expect(text(find(element, "#filters .summary dd"))).toBe("2 jobs · Thu 24 Dec");
  });

  it("keys a fitting's job by its fitting and names it", async () => {
    const element = await view(
      connection().on("get_filter", { ...filterInfo, filters: [efxWithSprayBar] }),
    );

    const job = find(element, "#filters [data-filter=efx] li[data-care='clean::spray_bar']");
    expect(text(job)).toContain("Clean Spray bar");
  });

  it("says when a filter has no care set", async () => {
    const element = await view(
      connection().on("get_filter", { ...filterInfo, filters: [{ ...efx, care: [], flow: null }] }),
    );

    expect(text(find(element, "#filters"))).toContain("EFX 400: no care set");
  });

  it("skips and completes today's tasks", async () => {
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-03",
      tasks: [{ ...tasks[0], text: "Trim plants" }],
      reminders: {},
    });
    const element = await view(conn);
    let changes = 0;
    document.body.addEventListener("tk-changed", () => (changes += 1));

    find(element, "#today button.skip").click();
    await settle(element);
    expect(conn.last("skip_task").args).toEqual({ task_id: "t1" });

    find(element, "#today button.complete").click();
    await settle(element);
    expect(conn.last("complete_task").args).toEqual({ task_id: "t1" });
    expect(changes).toBe(2);
  });

  it("gives test and dose tasks a Log button, which opens the Log's form for the task", async () => {
    const dose = { ...tasks[1], id: "t4", state: "open" };
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-03",
      tasks: [tasks[0], dose],
      reminders: {},
    });
    const element = await view(conn);
    const requests: RecordRequest[] = [];
    document.body.addEventListener(RECORD, (event) => {
      requests.push((event as CustomEvent<RecordRequest>).detail);
    });

    expect(findAll(element, "#today button").map(text)).toEqual(["Skip", "Log", "Skip", "Log"]);
    for (const button of findAll(element, "#today button.log") as HTMLElement[]) button.click();
    await settle(element);

    expect(requests).toEqual([
      { form: "test", taskId: "t1" },
      { form: "dose", taskId: "t4" },
    ]);
    expect(conn.types().filter((type) => type.endsWith("complete_task"))).toEqual([]);
  });

  it("logs a dose task that names its product and amount on Log, with no form", async () => {
    const dose = {
      ...tasks[1],
      id: "t4",
      state: "open",
      text: "Bio-CO2 3.6 ml",
      dose: { product: "ARKA Bio-CO2", amount_ml: 3.6 },
    };
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-03",
      tasks: [dose],
      reminders: {},
    });
    const element = await view(conn);
    const requests: RecordRequest[] = [];
    document.body.addEventListener(RECORD, (event) => {
      requests.push((event as CustomEvent<RecordRequest>).detail);
    });

    find(element, "#today button.log").click();
    await settle(element);

    expect(conn.last("complete_task").args).toEqual({ task_id: "t4" });
    expect(requests).toEqual([]);
  });

  it("sends a new request on each Log click, so the Log page reopens the form", async () => {
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-03",
      tasks: [tasks[0]],
      reminders: {},
    });
    const element = await view(conn);
    const requests: RecordRequest[] = [];
    document.body.addEventListener(RECORD, (event) => {
      requests.push((event as CustomEvent<RecordRequest>).detail);
    });

    const log = find(element, "#today button.log");
    log.click();
    log.click();

    expect(requests).toHaveLength(2);
    expect(requests[0]).toEqual(requests[1]);
    expect(requests[0]).not.toBe(requests[1]);
  });

  describe("filter care", () => {
    const filterTask = {
      id: "t9",
      date: "2026-11-26",
      slot: "task",
      time: "09:00",
      text: "Inspect the EFX 400",
      state: "open",
      note: null,
      dose: null,
    };

    function withFilterTask(): FakeConnection {
      return connection()
        .on("get_filter", filterInfo)
        .on("get_plan", {
          start: "2026-11-26",
          end: "2026-12-03",
          tasks: [...tasks, filterTask],
          reminders: {},
        });
    }

    it("gives a task that names a filter the filter icon and one button to record it", async () => {
      const element = await view(withFilterTask());
      const task = find(element, "#today li.filter-task");
      expect(task.getAttribute("data-filter")).toBe("efx");
      expect(text(task)).toContain("09:00 · Filter care");
      expect(findAll(task, "button").map((button) => button.className)).toEqual([
        "skip",
        "record-care primary with-icon",
      ]);
      expect(findAll(element, "#today button.complete")).toHaveLength(1);
    });

    it("records what was done, then completes the task", async () => {
      const conn = withFilterTask();
      const element = await view(conn);
      let changes = 0;
      document.body.addEventListener("tk-changed", () => (changes += 1));

      find(element, "#today button.record-care").click();
      await settle(element);
      const care = find(element, "#today tk-dialog.care tk-filter-care");
      expect(text(care)).toContain('completes "Inspect the EFX 400"');
      find(care, "button.save").click();
      await settle(element);

      expect(conn.last("record_filter_check").args).toEqual({
        filter_id: "efx",
        done: [{ care: "clean", media_id: "sponge" }],
      });
      expect(conn.last("complete_task").args).toEqual({ task_id: "t9" });
      expect(findAll(element, "tk-dialog.care")).toEqual([]);
      expect(changes).toBe(1);
    });

    it("records from the Filter card and completes today's open task for that filter", async () => {
      const conn = withFilterTask();
      const element = await view(conn);
      find(element, "#filters [data-filter=efx] button.record-care").click();
      await settle(element);
      find(find(element, "#filters tk-filter-care"), "button.save").click();
      await settle(element);

      expect(conn.last("record_filter_check").args).toMatchObject({ filter_id: "efx" });
      expect(conn.last("complete_task").args).toEqual({ task_id: "t9" });
    });

    it("records from the Filter card without a task", async () => {
      const conn = connection().on("get_filter", filterInfo);
      const element = await view(conn);
      find(element, "#filters button.record-care").click();
      await settle(element);
      const care = find(element, "#filters tk-filter-care");
      expect(text(care)).not.toContain("completes");
      find(care, "button.save").click();
      await settle(element);

      expect(conn.last("record_filter_check").args).toMatchObject({ filter_id: "efx" });
      expect(conn.sent.filter((message) => message.type.endsWith("complete_task"))).toEqual([]);
    });

    it("keeps the form open with the error when recording fails", async () => {
      const conn = withFilterTask().fail("record_filter_check", "invalid_input", "Unknown medium");
      const element = await view(conn);
      find(element, "#today button.record-care").click();
      await settle(element);
      find(find(element, "tk-filter-care"), "button.save").click();
      await settle(element);

      expect(find(find(element, "tk-filter-care"), ".error").textContent).toBe("Unknown medium");
      expect(conn.sent.filter((message) => message.type.endsWith("complete_task"))).toEqual([]);
    });

    it("closes the form once the care is recorded, even when the task fails to complete", async () => {
      const conn = withFilterTask().fail("complete_task", "not_found", "No such task");
      const element = await view(conn);
      find(element, "#today button.record-care").click();
      await settle(element);
      find(find(element, "tk-filter-care"), "button.save").click();
      await settle(element);

      expect(
        conn.sent.filter((message) => message.type.endsWith("record_filter_check")),
      ).toHaveLength(1);
      expect(findAll(element, "tk-dialog.care")).toEqual([]);
      expect(find(element, "p.error").textContent).toBe("No such task");
    });

    it("completes every open task of today for the filter from the Filter card", async () => {
      const second = { ...filterTask, id: "t10", text: "Clean the EFX sponge" };
      const conn = withFilterTask().on("get_plan", {
        start: "2026-11-26",
        end: "2026-12-03",
        tasks: [...tasks, filterTask, second],
        reminders: {},
      });
      const element = await view(conn);
      find(element, "#filters [data-filter=efx] button.record-care").click();
      await settle(element);
      const care = find(element, "#filters tk-filter-care");
      expect(text(care)).toContain('completes "Inspect the EFX 400", "Clean the EFX sponge"');
      find(care, "button.save").click();
      await settle(element);

      expect(
        conn.sent
          .filter((message) => message.type.endsWith("complete_task"))
          .map((message) => message.args),
      ).toEqual([{ task_id: "t9" }, { task_id: "t10" }]);
    });

    it("shows the tasks that did complete when a later one fails", async () => {
      const second = { ...filterTask, id: "t10", text: "Clean the EFX sponge" };
      let plan = [...tasks, filterTask, second];
      const conn = withFilterTask()
        .on("get_plan", () => ({
          start: "2026-11-26",
          end: "2026-12-03",
          tasks: plan,
          reminders: {},
        }))
        .on("complete_task", (message) => {
          if (JSON.stringify(message.args) === JSON.stringify({ task_id: "t10" })) {
            throw new Error("No such task");
          }
          plan = plan.map((task) => (task.id === "t9" ? { ...task, state: "complete" } : task));
          return {};
        });
      const element = await view(conn);
      find(element, "#filters [data-filter=efx] button.record-care").click();
      await settle(element);
      find(find(element, "#filters tk-filter-care"), "button.save").click();
      await settle(element);

      expect(findAll(element, "tk-dialog.care")).toEqual([]);
      expect(find(element, "p.error").textContent).toBe("No such task");
      expect(findAll(element, "#today li.filter-task button.record-care")).toHaveLength(1);
    });

    it("closes the form without recording", async () => {
      const conn = withFilterTask();
      const element = await view(conn);
      find(element, "#today button.record-care").click();
      await settle(element);
      find(element, "tk-dialog.care").dispatchEvent(new CustomEvent("tk-dialog-closed"));
      await settle(element);

      expect(findAll(element, "tk-dialog.care")).toEqual([]);
      expect(conn.sent.filter((message) => message.type.endsWith("record_filter_check"))).toEqual(
        [],
      );
    });

    it("shows a done filter task without buttons", async () => {
      const element = await view(
        withFilterTask().on("get_plan", {
          start: "2026-11-26",
          end: "2026-12-03",
          tasks: [{ ...filterTask, state: "complete" }],
          reminders: {},
        }),
      );
      const task = find(element, "#today li.filter-task");
      expect(findAll(task, "button")).toEqual([]);
      expect(text(task)).toContain("complete");
    });

    describe("care tasks", () => {
      const careTask = {
        ...filterTask,
        id: "care-efx-20261126",
        time: null,
        text: "EFX 400: Clean Black sponge",
      };

      function withCareTask(): FakeConnection {
        return withFilterTask().on("get_plan", {
          start: "2026-11-26",
          end: "2026-12-03",
          tasks: [...tasks, careTask],
          reminders: {},
        });
      }

      it("records the care and leaves the care task to the check", async () => {
        const conn = withCareTask();
        const element = await view(conn);
        expect(find(element, "#today li.filter-task").getAttribute("data-filter")).toBe("efx");

        find(element, "#today button.record-care").click();
        await settle(element);
        find(find(element, "tk-filter-care"), "button.save").click();
        await settle(element);

        expect(conn.last("record_filter_check").args).toMatchObject({ filter_id: "efx" });
        expect(conn.sent.filter((message) => message.type.endsWith("complete_task"))).toEqual([]);
      });

      it("opens the filter's care form for the care task a reminder names", async () => {
        const element = mount<TkOverview>("tk-overview", {
          api: new TankkeeperApi(withCareTask()),
          recordTask: { form: "care", taskId: "care-efx-20261126" },
        });
        await settle(element);

        expect(findAll(element, "#filters [data-filter=efx] tk-filter-care")).toHaveLength(1);
      });

      it.each<RecordRequest>([
        { form: "care", taskId: "care-gone-20261126" },
        { form: "test", taskId: "t1" },
      ])(
        "opens no form for a task that is not a current filter's care: $taskId",
        async (recordTask) => {
          const element = mount<TkOverview>("tk-overview", {
            api: new TankkeeperApi(withCareTask()),
            recordTask,
          });
          await settle(element);

          expect(findAll(element, "tk-filter-care")).toEqual([]);
        },
      );
    });
  });

  it("leaves the tank, the water, the lights and the limits to the Tank page", async () => {
    const element = await view(connection());

    expect(findAll(element, "#tank, #water, #light, #rules")).toEqual([]);
    expect(cogs(element)).toEqual([]);
  });

  it("shows a tank without water values", async () => {
    const element = await view(connection().on("get_tank", { ...tank, water: null }));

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
    expect(find(element, "#trends .tiles").getAttribute("style")).toBe("--cols: 4");
  });

  it("puts up to 6 trend tiles in one row", async () => {
    const element = await view(connection());

    expect(find(element, "#trends .tiles").getAttribute("style")).toBe("--cols: 2");
  });

  it("lists every parameter when there are no readings", async () => {
    const element = await view(connection().on("get_log", { entries: [] }));

    expect(findAll(element, "#parameters svg")).toEqual([]);
    expect(text(find(element, "#parameters"))).toContain(
      "No readings yet for: Ammonia (ppm), Nitrite (ppm), Nitrate (mg/l), pH",
    );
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

  it("shows an away period from a week before it starts, and while away", async () => {
    const away = {
      id: "a1",
      start: "2026-11-30",
      end: "2026-12-02",
      note: "",
      last_home: "2026-11-29",
      first_back: "2026-12-03",
      tasks_changed: [],
      changes: [],
    };
    const later = { ...away, id: "a2", start: "2026-12-04", end: "2026-12-05" };
    let element = await view(connection().on("list_away", { away: [later], away_today: null }));
    expect(findAll(element, ".away-card")).toEqual([]);

    element = await view(connection().on("list_away", { away: [away], away_today: null }));
    let card = find(element, ".away-card");
    expect(text(card)).toBe(
      "Away in 4 days Mon 30 Nov to Wed 2 Dec No reminders Feeding off Report at 20:05",
    );

    vi.setSystemTime(new Date(2026, 11, 1, 10));
    element = await view(
      connection()
        .on("list_away", { away: [away], away_today: "a1" })
        .on("get_plan", { start: "2026-12-01", end: "2026-12-08", tasks: [], reminders: {} }),
    );
    card = find(element, ".away-card");
    expect(text(card)).toContain("Away, day 2 of 3 Back Thu 3 Dec");
    expect(text(find(element, "#today"))).toContain("No tasks while you are away");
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

  it("shows tasks with missing details", async () => {
    const conn = connection()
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
        rules: [
          { rule: "test", level: "act", reason: "No test for 4 days", action: null, reading: null },
        ],
      });
    const element = await view(conn);
    expect(text(find(element, "#today"))).toContain("Test water skip");
    expect(text(find(element, "#week"))).toBe("Next 7 days Sat 28 Nov 1 task Trim plants");
    expect(text(find(element, "#status li[data-rule=test]"))).toBe("test No test for 4 days");
  });

  it("counts the tasks on each day of the week", async () => {
    const conn = connection().on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-03",
      tasks: [tasks[2], { ...tasks[2], id: "trim-2", text: "Top up", time: null }],
      reminders: {},
    });
    const element = await view(conn);
    expect(findAll(element, "#week .day").map(text)).toEqual([
      "Sat 28 Nov 2 tasks Trim plants 09:00 Top up",
    ]);
  });

  it("shows why it cannot load", async () => {
    const element = await view(
      connection().fail("get_status", "not_loaded", "TankKeeper is not loaded"),
    );
    expect(find(element, ".error").textContent).toBe("TankKeeper is not loaded");
  });

  it("shows a failed accept on its proposal, above the buttons", async () => {
    const conn = connection().fail("accept_proposal", "invalid_input", "Already decided");
    const element = await view(conn);
    find(element, "#waiting ha-icon-button.accept").click();
    await settle(element);
    const alert = find(element, "#waiting li .action-error");
    expect(text(alert)).toBe("Couldn't accept this Already decided");
    expect(alert.nextElementSibling?.classList.contains("actions")).toBe(true);
    expect(findAll(element, "p.error")).toEqual([]);
  });

  it("clears a proposal's error when the next try works", async () => {
    const conn = connection().fail("accept_proposal", "invalid_input", "Already decided");
    const element = await view(conn);
    find(element, "#waiting ha-icon-button.accept").click();
    await settle(element);
    conn.on("accept_proposal", { state: "accepted" });
    find(element, "#waiting ha-icon-button.accept").click();
    await settle(element);
    expect(findAll(element, ".action-error")).toEqual([]);
  });

  it("shows a failed reject on its proposal", async () => {
    const conn = connection().fail("reject_proposal", "invalid_input", "Already decided");
    const element = await view(conn);
    find(element, "#waiting ha-icon-button.reject").click();
    await settle(element);
    expect(text(find(element, "#waiting li .action-error"))).toBe(
      "Couldn't reject this Already decided",
    );
  });

  describe("the check from the toolbar", () => {
    async function analysed(found: PhotoCheck): Promise<TkOverview> {
      const element = await view(connection());
      element.result = found;
      await settle(element);
      return element;
    }

    it("shows nothing before a check", async () => {
      expect(findAll(await view(connection()), "#result")).toEqual([]);
    });

    it("shows what the check found, and loads again", async () => {
      const conn = connection();
      const element = await view(conn);
      const loads = conn.sent.filter((message) => message.type === "tankkeeper/get_status").length;
      element.result = check;
      await settle(element);

      const result = text(find(element, "#result"));
      expect(result).toContain("Issue found");
      expect(result).toContain("Brown film on the plant leaves.");
      expect(result).toContain("Suggested: Wipe the leaves and dose less.");
      expect(conn.sent.filter((message) => message.type === "tankkeeper/get_status").length).toBe(
        loads + 1,
      );
    });

    it("says when Claude found no issue, and why Claude did not look", async () => {
      const quiet = await analysed({
        ...check,
        issue: false,
        suggestion: null,
        summary: "All clear.",
      });
      expect(text(find(quiet, "#result"))).toContain("No issue found");
      expect(text(find(quiet, "#result"))).not.toContain("Suggested");

      const unasked = await analysed({
        ...check,
        asked: false,
        issue: false,
        summary: null,
        suggestion: null,
        note: "No comment: the daily cap of 5 is reached.",
      });
      const result = text(find(unasked, "#result"));
      expect(result).toContain("No comment: the daily cap of 5 is reached.");
      expect(result).not.toContain("issue found");
    });

    it("links to the check in the Camera section", async () => {
      const scrolled: Element[] = [];
      vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
        scrolled.push(this);
      });
      const element = await analysed(check);

      const link = find(element, "#result a.camera-link");
      expect(link.textContent).toBe("See it in the Camera section");
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      link.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(true);
      expect(scrolled.map((item) => item.tagName)).toEqual(["TK-CAMERA"]);
      vi.restoreAllMocks();
    });
  });
});
