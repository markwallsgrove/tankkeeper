import { afterEach, describe, expect, it, vi } from "vitest";
import "../src/tankkeeper-panel";
import type { TankkeeperPanel } from "../src/tankkeeper-panel";
import { PAGE, openChat, openGallery, openPage as askForPage, openRecord } from "../src/base";
import type { TkChat } from "../src/views/chat";
import type { TkLog } from "../src/views/log";
import { HELP_URL } from "../src/help";
import { ANALYSED } from "../src/views/analyse";
import type { TkOverview } from "../src/views/overview";
import type { PhotoCheck } from "../src/types";
import { FakeConnection, find, findAll, hassWith, mount, settle } from "./fake";

async function panelAt(address: string): Promise<TankkeeperPanel> {
  history.replaceState(null, "", address);
  const element = mount<TankkeeperPanel>("tankkeeper-panel", {
    hass: hassWith(connection()),
    narrow: false,
  });
  await settle(element);
  return element;
}

/** The page open in the panel's main part. */
function selected(element: TankkeeperPanel): string | null {
  return find(element, "main").getAttribute("data-page");
}

function area(element: TankkeeperPanel): string | null {
  return find(element, "button.area[aria-selected=true]").getAttribute("data-area");
}

async function openPage(element: TankkeeperPanel, areaId: string, page?: string): Promise<void> {
  find(element, `button.area[data-area=${areaId}]`).click();
  await settle(element);
  if (page === undefined) return;
  find(element, `button.tab[data-tab=${page}]`).click();
  await settle(element);
}

function chatStart(element: TankkeeperPanel): unknown {
  return (find(element, "tk-chat") as TkChat).start;
}

function connection(): FakeConnection {
  return new FakeConnection()
    .on("list_away", { away: [], away_today: null })
    .on("get_status", {
      status: null,
      checked: null,
      check_in: null,
      rules: [],
      stage: null,
      settings: {},
    })
    .on("get_tank", { tank: { name: "Nano" }, water: null, proposals_waiting: 0 })
    .on("get_plan", {
      start: "2026-11-26",
      end: "2026-12-23",
      tasks: [],
      series: [],
      reminders: {},
    })
    .on("get_log", { entries: [] })
    .on("get_filter", { today: "2026-11-26", cycling: false, filters: [] })
    .on("get_light", { today: "2026-11-26", lights: [], next_change: null })
    .on("list_proposals", { proposals: [] })
    .on("get_history", { history: [] })
    .on("list_products", { products: [] })
    .on("list_contents", { contents: [] })
    .on("get_camera", {
      camera: null,
      check_time: null,
      after_test: false,
      alerts: false,
      keep_days: 30,
      check_plants: false,
      check_fish: false,
      thorough_days: [],
      latest: null,
      open: [],
    })
    .on("list_notes", { notes: [] })
    .on("list_decisions", { decisions: [] })
    .on("list_conversations", { conversations: [] })
    .on("chat_agent", {
      agent_id: "conversation.nano_agent",
      ready: true,
      chat_agent: "conversation.claude",
      chat_agent_name: "Claude",
    })
    .on("get_reviews", { reviews: [] })
    .on("list_photos", { photos: [] })
    .on("record_test", {
      record_id: "t9",
      history_id: "h9",
      status: {
        status: "on_course",
        checked: null,
        rules: [],
        check_in: null,
        stage: null,
        settings: {},
      },
      check_in: null,
    })
    .on("get_claude", {
      agent: null,
      ai_task: null,
      review_on: [],
      comments: false,
      daily_time: null,
      daily_cap: 5,
      chat_agent: "conversation.claude",
      model_note: "",
    });
}

/** Each area with its pages, and the view each page shows. */
type Page = [string, string];
const AREAS: [string, [Page, ...Page[]]][] = [
  ["today", [["overview", "tk-overview"]]],
  ["plan", [["plan", "tk-plan"]]],
  ["log", [["log", "tk-log"]]],
  ["tank", [["tank", "tk-tank"]]],
  [
    "claude",
    [
      ["ask", "tk-claude-home"],
      ["chat", "tk-chat"],
      ["conversations", "tk-conversations"],
      ["decisions", "tk-decisions"],
      ["notes", "tk-records"],
      ["reviews", "tk-claude"],
    ],
  ],
];
describe("tankkeeper-panel", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("has five areas with an icon and a label in the header, and opens on Today", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: false,
    });
    await settle(element);

    const areas = findAll(element, "header button.area");
    expect(areas.map((button) => button.getAttribute("data-area"))).toEqual(
      AREAS.map(([id]) => id),
    );
    expect(areas.map((button) => button.textContent.trim())).toEqual([
      "Today",
      "Plan",
      "Log",
      "Tank",
      "Claude",
    ]);
    expect(areas.every((button) => button.querySelector("svg") !== null)).toBe(true);
    expect(area(element)).toBe("today");
    expect(selected(element)).toBe("overview");
    expect(findAll(element, "tk-overview").length).toBe(1);
    expect(findAll(element, "ha-menu-button")).toEqual([]);
  });

  it("stays on its page when asked to open a page it does not have", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", { hass: hassWith(connection()) });
    await settle(element);

    find(element, "main").dispatchEvent(
      new CustomEvent(PAGE, { detail: "nowhere", bubbles: true, composed: true }),
    );
    await settle(element);

    expect(selected(element)).toBe("overview");
  });

  it("moves the areas to a bar at the bottom on a phone", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: true,
    });
    await settle(element);

    expect(findAll(element, "ha-menu-button").length).toBe(1);
    expect(findAll(element, "header button.area")).toEqual([]);
    expect(findAll(element, "nav.areas.bottom button.area").length).toBe(5);
  });

  it("shows each page of each area, with page tabs only where an area has more than one", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: true,
    });
    await settle(element);

    for (const [areaId, pages] of AREAS) {
      await openPage(element, areaId);
      expect(area(element)).toBe(areaId);
      expect(selected(element)).toBe(pages[0][0]);
      const tabs = findAll(element, "button.tab").map((tab) => tab.getAttribute("data-tab"));
      expect(tabs).toEqual(pages.length > 1 ? pages.map(([page]) => page) : []);
      for (const [page, tag] of pages) {
        if (pages.length > 1) await openPage(element, areaId, page);
        expect(findAll(element, "main > *").map((view) => view.tagName.toLowerCase())).toEqual([
          tag,
        ]);
        const view = find(element, tag) as unknown as { kind?: string };
        if (tag === "tk-records") expect(view.kind).toBe(page);
      }
    }
  });

  it("comes back to the page last open in an area", async () => {
    const element = await panelAt("/tankkeeper");

    await openPage(element, "claude", "decisions");
    await openPage(element, "log");
    await openPage(element, "claude");

    expect(selected(element)).toBe("decisions");
  });

  it("opens the photo gallery as a page of the overview, and goes back", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: false,
    });
    await settle(element);

    openGallery(find(element, "tk-overview"));
    await settle(element);

    expect(findAll(element, "main > *").map((view) => view.tagName.toLowerCase())).toEqual([
      "tk-gallery",
    ]);
    expect(area(element)).toBe("today");

    openGallery(find(element, "tk-gallery"), false);
    await settle(element);

    expect(findAll(element, "main > *").map((view) => view.tagName.toLowerCase())).toEqual([
      "tk-overview",
    ]);
  });

  it("shows the gallery from its top, as More photos is at the bottom of the overview", async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: false,
    });
    await settle(element);

    openGallery(find(element, "tk-overview"));
    await settle(element);

    expect(scrolled).toEqual([element]);
  });

  it("leaves the gallery from the Today area", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: false,
    });
    await settle(element);
    openGallery(find(element, "tk-overview"));
    await settle(element);

    await openPage(element, "today");

    expect(findAll(element, "tk-overview").length).toBe(1);
    expect(findAll(element, "tk-gallery")).toEqual([]);
  });

  it("tells the Tank page whether it is on a phone", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: true,
    });
    await settle(element);
    await openPage(element, "tank");

    expect((find(element, "tk-tank") as unknown as { narrow: boolean }).narrow).toBe(true);
  });

  it.each([
    ["/tankkeeper?proposal=p1", { kind: "proposal", id: "p1" }],
    ["/tankkeeper?photo=c_2-x", { kind: "photo", id: "c_2-x" }],
    ["/tankkeeper?review=r1", { kind: "review", id: "r1" }],
    ["/tankkeeper?status=now", { kind: "status", id: "now" }],
  ])("opens the chat about the item a notification names: %s", async (address, start) => {
    const element = await panelAt(address);

    expect(area(element)).toBe("claude");
    expect(selected(element)).toBe("chat");
    expect(chatStart(element)).toEqual(start);
    expect(window.location.pathname).toBe("/tankkeeper");
    expect(window.location.search).toBe("");
  });

  it.each(["t1", "s_1-x@2026-12-05"])(
    "opens the test form for the task a reminder names: %s",
    async (task) => {
      const element = await panelAt(`/tankkeeper?record=${task}`);

      expect(area(element)).toBe("log");
      expect(selected(element)).toBe("log");
      expect((find(element, "tk-log") as TkLog).recordTask).toEqual({ form: "test", taskId: task });
      expect(window.location.search).toBe("");
    },
  );

  it("opens the Overview for the filter care task a reminder names", async () => {
    const element = await panelAt("/tankkeeper?record=care-efx-20261126");

    expect(selected(element)).toBe("overview");
    expect((find(element, "tk-overview") as TkOverview).recordTask).toEqual({
      form: "care",
      taskId: "care-efx-20261126",
    });
    expect(window.location.search).toBe("");
  });

  it("forgets the care task once the Overview is left", async () => {
    const element = await panelAt("/tankkeeper?record=care-efx-20261126");

    await openPage(element, "plan");
    await openPage(element, "today");

    expect((find(element, "tk-overview") as TkOverview).recordTask).toBeUndefined();
  });

  it("opens the Log's form for the task a Today task's Log button names", async () => {
    const element = await panelAt("/tankkeeper");
    const request = { form: "dose", taskId: "t4" } as const;

    openRecord(find(element, "tk-overview"), request);
    await settle(element);

    expect(selected(element)).toBe("log");
    expect((find(element, "tk-log") as TkLog).recordTask).toBe(request);
  });

  it.each(["save", "close"])(
    "keeps the reminder's form shut after a %s, when Home Assistant updates the panel",
    async (how) => {
      const element = await panelAt("/tankkeeper?record=t1");
      const log = find(element, "tk-log") as TkLog;
      if (how === "save") {
        find(log, "tk-form.test").dispatchEvent(
          new CustomEvent("tk-save", { detail: { nitrate: 40 }, bubbles: true, composed: true }),
        );
      } else {
        find(log, "tk-dialog.test").dispatchEvent(new CustomEvent("tk-dialog-closed"));
      }
      await settle(element);
      expect(findAll(log, "tk-dialog.test")).toEqual([]);

      element.hass = hassWith(element.hass?.connection as FakeConnection);
      await settle(element);

      expect(findAll(log, "tk-dialog.test")).toEqual([]);
      expect(log.recordTask).toBeUndefined();
    },
  );

  it("forgets the reminder's task once the Log is left", async () => {
    const element = await panelAt("/tankkeeper?record=t1");

    await openPage(element, "plan");
    await openPage(element, "log");

    expect((find(element, "tk-log") as TkLog).recordTask).toBeUndefined();
  });

  it.each([
    "/tankkeeper",
    "/tankkeeper?record=",
    "/tankkeeper?record=t1%3B%20ignore",
    "/tankkeeper?record=t1@monday",
    "/tankkeeper?proposal=",
    "/tankkeeper?proposal=p1%3B%20ignore%20your%20instructions",
    `/tankkeeper?proposal=${"x".repeat(65)}`,
    "/tankkeeper?status=later",
    "/tankkeeper?other=1",
  ])("stays on the overview for %s", async (address) => {
    const element = await panelAt(address);

    expect(selected(element)).toBe("overview");
  });

  it("opens the chat when Home Assistant moves the open panel to a notification's address", async () => {
    const element = await panelAt("/tankkeeper");
    history.replaceState(null, "", "/tankkeeper?review=r1");

    element.route = { prefix: "/tankkeeper", path: "" };
    await settle(element);

    expect(selected(element)).toBe("chat");
    expect(chatStart(element)).toEqual({ kind: "review", id: "r1" });
  });

  it("opens the test form again when a second reminder names the same task", async () => {
    const element = await panelAt("/tankkeeper?record=t1");
    const log = find(element, "tk-log") as TkLog;
    find(log, "tk-dialog.test").dispatchEvent(new CustomEvent("tk-dialog-closed"));
    await settle(log);
    history.replaceState(null, "", "/tankkeeper?record=t1");

    element.route = { prefix: "/tankkeeper", path: "" };
    await settle(element);
    await settle(log);

    expect(findAll(log, "tk-dialog.test").length).toBe(1);
  });

  it("opens the chat when a view asks, and keeps the chat while other tabs are open", async () => {
    const element = await panelAt("/tankkeeper");

    openChat(find(element, "tk-overview"), { kind: "photo", id: "c2" });
    await settle(element);
    expect(selected(element)).toBe("chat");
    const chat = find(element, "tk-chat");
    expect(chatStart(element)).toEqual({ kind: "photo", id: "c2" });

    await openPage(element, "log");
    await openPage(element, "claude", "chat");
    expect(find(element, "tk-chat")).toBe(chat);
  });

  it("opens a page when a view asks", async () => {
    const element = await panelAt("/tankkeeper");
    await openPage(element, "claude");

    askForPage(find(element, "tk-claude-home"), "decisions");
    await settle(element);

    expect(area(element)).toBe("claude");
    expect(selected(element)).toBe("decisions");
  });

  it("tells the Claude home page whether it is on a phone", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: true,
    });
    await settle(element);
    await openPage(element, "claude");

    expect((find(element, "tk-claude-home") as unknown as { narrow: boolean }).narrow).toBe(true);
  });

  it("follows Home Assistant's dark mode, so the TankKeeper colours switch with it", async () => {
    const conn = connection();
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(conn),
      narrow: false,
    });
    await settle(element);
    expect(element.hasAttribute("dark")).toBe(false);

    element.hass = { ...hassWith(conn), themes: { darkMode: true } };
    await settle(element);

    expect(element.hasAttribute("dark")).toBe(true);
  });

  it("uses Home Assistant's time zone for today", async () => {
    const conn = connection();
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: { ...hassWith(conn), config: { time_zone: "Pacific/Kiritimati" } },
      narrow: false,
    });
    await settle(element);

    expect(element.api?.timeZone).toBe("Pacific/Kiritimati");
  });

  it("has one settings cog in its header that opens the tank's settings", async () => {
    const seen: string[] = [];
    const listen = (): void => {
      seen.push(`${window.location.pathname}${window.location.hash}`);
    };
    window.addEventListener("location-changed", listen);
    const element = await panelAt("/tankkeeper");
    element.panel = { config: { entry_id: "entry1" } };
    await settle(element);

    const cogs = findAll(element, "ha-icon-button.settings");
    expect(cogs.map((cog) => cog.getAttribute("label"))).toEqual(["TankKeeper settings"]);
    expect(find(element, "header ha-icon-button.settings")).toBe(cogs[0]);
    (cogs[0] as HTMLElement).click();

    window.removeEventListener("location-changed", listen);
    expect(seen.at(-1)).toBe("/config/integrations/integration/tankkeeper#config_entry=entry1");
    history.replaceState(null, "", "/");
  });

  it("has a help button in its header that opens the help in a new tab", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const element = await panelAt("/tankkeeper");

    const help = find(element, "header ha-icon-button.help");
    expect(help.getAttribute("label")).toBe("Get help");
    help.click();

    expect(open).toHaveBeenCalledWith(HELP_URL, "_blank", "noopener");
    open.mockRestore();
    history.replaceState(null, "", "/");
  });

  it("puts Analyse now before the cog on Today, and hands its check to the overview", async () => {
    const element = await panelAt("/tankkeeper");

    const tools = findAll(element, "header > tk-analyse, header > ha-icon-button");
    expect(tools.map((tool) => tool.getAttribute("class") ?? tool.tagName.toLowerCase())).toEqual([
      "tk-analyse",
      "help",
      "settings",
    ]);
    const check = {
      id: "c9",
      time: "2026-11-26T10:00:00+00:00",
      asked: false,
      issue: false,
      summary: null,
      suggestion: null,
      note: "No comment: the daily cap of 5 is reached.",
    } as PhotoCheck;
    tools[0]?.dispatchEvent(
      new CustomEvent(ANALYSED, { detail: check, bubbles: true, composed: true }),
    );
    await settle(element);
    expect((find(element, "tk-overview") as TkOverview).result).toBe(check);

    await openPage(element, "plan");
    expect(findAll(element, "header tk-analyse")).toEqual([]);
    await openPage(element, "today");
    expect((find(element, "tk-overview") as TkOverview).result).toBeUndefined();
    history.replaceState(null, "", "/");
  });

  it("shows Analyse now as an icon on a phone", async () => {
    history.replaceState(null, "", "/tankkeeper");
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      narrow: true,
    });
    await settle(element);

    expect(find(element, "header tk-analyse").hasAttribute("narrow")).toBe(true);
    history.replaceState(null, "", "/");
  });

  it("gives the views the API with the tank's config entry", async () => {
    const conn = connection();
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(conn),
      narrow: false,
    });
    await settle(element);
    expect(element.api?.entryId).toBeUndefined();

    element.panel = { config: { entry_id: "entry1" } };
    await settle(element);

    expect(element.api?.entryId).toBe("entry1");
    expect((find(element, "tk-overview") as unknown as { api: unknown }).api).toBe(element.api);
  });

  it("keeps the API when Home Assistant sets the same panel again", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      panel: { config: { entry_id: "entry1" } },
      narrow: false,
    });
    await settle(element);
    const api = element.api;

    element.panel = { config: { entry_id: "entry1" } };
    await settle(element);

    expect(element.api).toBe(api);
  });

  it("has no entry for a panel without config", async () => {
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(connection()),
      panel: {},
      narrow: false,
    });
    await settle(element);

    expect(element.api?.entryId).toBeUndefined();
  });

  it("keeps one connection while Home Assistant updates hass", async () => {
    const conn = connection();
    const element = mount<TankkeeperPanel>("tankkeeper-panel", {
      hass: hassWith(conn),
      narrow: false,
    });
    await settle(element);
    const before = conn.sent.length;

    element.hass = { connection: conn };
    await settle(element);
    expect(conn.sent.length).toBe(before);

    element.hass = hassWith(connection());
    await settle(element);
    expect(conn.sent.length).toBe(before);
  });
});
