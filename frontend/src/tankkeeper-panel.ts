import {
  mdiCalendarMonthOutline,
  mdiFishbowlOutline,
  mdiFormatListBulleted,
  mdiMessageTextOutline,
  mdiWhiteBalanceSunny,
} from "@mdi/js";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { TankkeeperApi } from "./api";
import { CHAT, GALLERY, PAGE, RECORD, RECORD_DONE, type ChatStart } from "./base";
import { icon } from "./buttons";
import { careTaskFilter } from "./filters";
import { helpButton } from "./help";
import { settingsButton } from "./settings";
import { tokens } from "./tokens";
import type { HomeAssistant, PanelInfo, PhotoCheck, RecordRequest, Route } from "./types";
import { ANALYSED } from "./views/analyse";
import "./views/chat";
import type { TkChat } from "./views/chat";
import "./views/claude";
import "./views/claude-home";
import "./views/conversations";
import "./views/decisions";
import "./views/gallery";
import "./views/log";
import "./views/overview";
import "./views/plan";
import "./views/records";
import "./views/tank";

/** The query parameters a notification's Discuss link opens the chat with. Ids are plain, as TankKeeper makes them. */
const DISCUSS_KINDS = ["proposal", "photo", "review", "status"] as const;
const PLAIN_ID = /^[0-9A-Za-z_-]{1,64}$/;

/** The item a notification's address names, if it names one TankKeeper could have made. */
export function discussed(search: string): ChatStart | undefined {
  const query = new URLSearchParams(search);
  for (const kind of DISCUSS_KINDS) {
    const id = query.get(kind);
    if (id === null) continue;
    const valid = kind === "status" ? id === "now" : PLAIN_ID.test(id);
    return valid ? { kind, id } : undefined;
  }
  return undefined;
}

/** A task id as TankKeeper makes them: plain, with the day after an @ for a repeating task's occurrence. */
const TASK_ID = /^[0-9A-Za-z_-]{1,64}(@\d{4}-\d{2}-\d{2})?$/;

/** The test or filter care task a reminder's Record link opens the form for, if the address names one. */
export function recorded(search: string): RecordRequest | undefined {
  const id = new URLSearchParams(search).get("record");
  if (id === null || !TASK_ID.test(id)) return undefined;
  return { form: careTaskFilter(id) === undefined ? "test" : "care", taskId: id };
}

/** The page whose form records a task: the Overview's filter care form, or the Log's test or dose form. */
export function recordPage(request: RecordRequest): "overview" | "log" {
  return request.form === "care" ? "overview" : "log";
}

/** The photo gallery: a page of Today, with no tab of its own. */
const PHOTOS = "photos";

interface Area {
  id: string;
  label: string;
  icon: string;
  /** The area's pages as id and label. The first opens when the area is first opened. */
  pages: [Page, ...Page[]];
}

/** A page as id and label. */
type Page = [string, string];

const TODAY: Area = {
  id: "today",
  label: "Today",
  icon: mdiWhiteBalanceSunny,
  pages: [["overview", "Today"]],
};

/** The five areas (docs/design/philosophy.md). */
const AREAS: Area[] = [
  TODAY,
  { id: "plan", label: "Plan", icon: mdiCalendarMonthOutline, pages: [["plan", "Plan"]] },
  { id: "log", label: "Log", icon: mdiFormatListBulleted, pages: [["log", "Log"]] },
  {
    id: "tank",
    label: "Tank",
    icon: mdiFishbowlOutline,
    pages: [["tank", "Tank"]],
  },
  {
    id: "claude",
    label: "Claude",
    icon: mdiMessageTextOutline,
    pages: [
      ["ask", "Ask"],
      ["chat", "Chat"],
      ["conversations", "Conversations"],
      ["decisions", "Decisions"],
      ["notes", "Notes"],
      ["reviews", "Reviews"],
    ],
  },
];

/** The area a page belongs to. The gallery belongs to Today. */
function areaOf(page: string): Area {
  const id = page === PHOTOS ? "overview" : page;
  return AREAS.find((area) => area.pages.some(([pageId]) => pageId === id)) ?? TODAY;
}

/** The TankKeeper sidebar panel. Home Assistant sets hass, panel and narrow. */
export class TankkeeperPanel extends LitElement {
  static override properties = {
    hass: { attribute: false },
    panel: { attribute: false },
    narrow: { type: Boolean, reflect: true },
    route: { attribute: false },
    page: { state: true },
    recordTask: { state: true },
    api: { state: true },
    dark: { type: Boolean, reflect: true },
    analysed: { state: true },
  };

  static override styles = [
    tokens,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 100%;
        background: var(--primary-background-color);
        color: var(--primary-text-color);
        font: var(--tk-type-body);
      }
      header {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: center;
        gap: var(--tk-space-2);
        padding: 0 var(--tk-space-4) 0 var(--tk-space-1);
        height: var(--header-height, 56px);
        background: var(--card-background-color, #fff);
        border-bottom: 1px solid var(--divider-color);
      }
      h1 {
        font: var(--tk-type-section);
        margin: 0 var(--tk-space-5) 0 var(--tk-space-3);
      }
      .spacer {
        flex: 1;
      }
      nav {
        display: flex;
        min-width: 0;
        overflow-x: auto;
      }
      button.area,
      button.tab {
        font: var(--tk-type-label);
        display: flex;
        align-items: center;
        gap: var(--tk-space-2);
        min-height: 44px;
        border: none;
        background: none;
        color: var(--secondary-text-color);
        cursor: pointer;
      }
      button.area:focus-visible,
      button.tab:focus-visible {
        outline: 2px solid var(--tk-accent);
        outline-offset: -2px;
      }
      button.area svg {
        width: 20px;
        height: 20px;
        fill: currentColor;
        flex: none;
      }
      header button.area {
        height: var(--header-height, 56px);
        padding: 0 var(--tk-space-4);
        border-bottom: 2px solid transparent;
      }
      header button.area[aria-selected="true"] {
        color: var(--tk-accent-text);
        border-bottom-color: var(--tk-accent);
      }
      nav.bottom {
        position: sticky;
        bottom: 0;
        z-index: 2;
        height: calc(64px + env(safe-area-inset-bottom, 0px));
        padding-bottom: env(safe-area-inset-bottom, 0px);
        box-sizing: border-box;
        background: var(--card-background-color, #fff);
        border-top: 1px solid var(--divider-color);
      }
      nav.bottom button.area {
        flex: 1;
        flex-direction: column;
        justify-content: center;
        gap: 2px;
        font-size: 12px;
      }
      nav.bottom button.area .pill {
        width: 56px;
        height: 28px;
        border-radius: 999px;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      nav.bottom button.area svg {
        width: 24px;
        height: 24px;
      }
      nav.bottom button.area[aria-selected="true"] {
        color: var(--tk-accent-text);
      }
      nav.bottom button.area[aria-selected="true"] .pill {
        background: var(--tk-accent-tint);
      }
      nav.pages {
        gap: var(--tk-space-2);
        overflow-x: auto;
        padding: var(--tk-space-3) var(--tk-space-4) 0;
        max-width: 1280px;
        width: 100%;
        margin: 0 auto;
        box-sizing: border-box;
      }
      button.tab {
        flex: 0 0 auto;
        padding: 0 var(--tk-space-4);
        border-radius: 999px;
        border: 1px solid var(--divider-color);
        background: var(--card-background-color, #fff);
        color: var(--primary-text-color);
      }
      button.tab[aria-selected="true"] {
        background: var(--tk-accent-tint);
        border-color: var(--tk-accent-tint);
        color: var(--tk-accent-text);
      }
      /* On a phone the page tabs are a grid of three equal cells, so every tab shows without scrolling. */
      :host([narrow]) nav.pages {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--tk-space-2);
        overflow: visible;
      }
      :host([narrow]) button.tab {
        justify-content: center;
        padding: 0 var(--tk-space-1);
      }
      main {
        flex: 1;
        width: 100%;
        max-width: 1280px;
        margin: 0 auto;
        padding: var(--tk-space-5) var(--tk-space-6) var(--tk-space-7);
        box-sizing: border-box;
      }
      :host([narrow]) main {
        padding: var(--tk-space-4) var(--tk-space-3);
      }
    `,
  ];

  declare hass: HomeAssistant | undefined;
  declare panel: PanelInfo | undefined;
  declare narrow: boolean;
  declare route: Route | undefined;
  declare page: string;
  /** The task whose form is open, while the page that has the form is open. */
  declare recordTask: RecordRequest | undefined;
  declare api: TankkeeperApi | undefined;
  declare dark: boolean;
  /** The check Analyse tank now last ran, which the Overview shows. */
  declare analysed: PhotoCheck | undefined;

  constructor() {
    super();
    this.hass = undefined;
    this.panel = undefined;
    this.narrow = false;
    this.route = undefined;
    this.addEventListener(CHAT, (event) => {
      this.openChat((event as CustomEvent<ChatStart>).detail);
    });
    this.addEventListener(PAGE, (event) => {
      const page = (event as CustomEvent<string>).detail;
      if (AREAS.some((area) => area.pages.some(([id]) => id === page))) this.page = page;
    });
    this.addEventListener(ANALYSED, (event) => {
      this.analysed = (event as CustomEvent<PhotoCheck>).detail;
    });
    this.addEventListener(GALLERY, (event) => {
      void this.openGallery((event as CustomEvent<boolean>).detail);
    });
    this.addEventListener(RECORD, (event) => {
      this.openRecord((event as CustomEvent<RecordRequest>).detail);
    });
    this.addEventListener(RECORD_DONE, () => {
      this.recordTask = undefined;
    });
    this.page = "overview";
    this.recordTask = undefined;
    this.api = undefined;
    this.dark = false;
    this.analysed = undefined;
  }

  /** The page last open in each area, so going back to an area opens it again. The gallery is never kept, so Today leaves it. */
  private readonly lastPage = new Map<string, string>();

  /** The chat stays the same element, so what was said stays while other tabs are open. */
  private readonly chat = document.createElement("tk-chat") as TkChat;

  override connectedCallback(): void {
    super.connectedCallback();
    this.followAddress();
  }

  /**
   * Open the chat about the item the address names, or the form for its task, then take it out of the address
   * so a reload does not again.
   */
  private followAddress(): void {
    const start = discussed(window.location.search);
    const task = recorded(window.location.search);
    if (window.location.search !== "") {
      history.replaceState(history.state, "", window.location.pathname);
    }
    if (start !== undefined) this.openChat(start);
    if (task !== undefined) this.openRecord(task);
  }

  private openRecord(request: RecordRequest): void {
    this.recordTask = request;
    this.page = recordPage(request);
  }

  /** Open the gallery from its top, since More photos is at the bottom of the overview, or go back to the overview. */
  private async openGallery(open: boolean): Promise<void> {
    this.page = open ? PHOTOS : "overview";
    await this.updateComplete;
    if (open) this.scrollIntoView({ block: "start" });
  }

  private openChat(start: ChatStart): void {
    this.chat.start = { ...start };
    this.page = "chat";
  }

  private openArea(area: Area): void {
    this.page = this.lastPage.get(area.id) ?? area.pages[0][0];
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("route")) this.followAddress();
    this.updateApi(changed);
    this.chat.api = this.api;
    if (changed.has("hass")) this.dark = this.hass?.themes?.darkMode === true;
    if (
      changed.has("page") &&
      this.recordTask !== undefined &&
      this.page !== recordPage(this.recordTask)
    ) {
      this.recordTask = undefined;
    }
    if (changed.has("page") && this.page !== "overview") this.analysed = undefined;
    if (changed.has("page") && this.page !== PHOTOS) {
      this.lastPage.set(areaOf(this.page).id, this.page);
    }
  }

  private updateApi(changed: PropertyValues<this>): void {
    const hass = this.hass;
    if (hass === undefined || !(changed.has("hass") || changed.has("panel"))) return;
    const entryId = this.panel?.config?.entry_id;
    if (this.connection === hass.connection && this.api?.entryId === entryId) return;
    this.connection = hass.connection;
    this.api = new TankkeeperApi(hass.connection, hass.config?.time_zone, entryId);
  }

  private connection: HomeAssistant["connection"] | undefined = undefined;

  private view(): TemplateResult {
    switch (this.page) {
      case "ask":
        return html`<tk-claude-home .api=${this.api} .narrow=${this.narrow}></tk-claude-home>`;
      case "chat":
        return html`${this.chat}`;
      case "plan":
        return html`<tk-plan .api=${this.api}></tk-plan>`;
      case "log":
        return html`<tk-log .api=${this.api} .recordTask=${this.recordTask}></tk-log>`;
      case "decisions":
        return html`<tk-decisions .api=${this.api}></tk-decisions>`;
      case "reviews":
        return html`<tk-claude .api=${this.api}></tk-claude>`;
      case "tank":
        return html`<tk-tank .api=${this.api} .narrow=${this.narrow}></tk-tank>`;
      case PHOTOS:
        return html`<tk-gallery .api=${this.api}></tk-gallery>`;
      case "conversations":
        return html`<tk-conversations .api=${this.api}></tk-conversations>`;
      case "notes":
        return html`${keyed(this.page, html`<tk-records .api=${this.api} .kind=${this.page}></tk-records>`)}`;
      default:
        return html`<tk-overview
          .api=${this.api}
          .result=${this.analysed}
          .recordTask=${this.recordTask}
        ></tk-overview>`;
    }
  }

  private areas(where: string): TemplateResult {
    const open = areaOf(this.page);
    return html`<nav class="areas ${where}" aria-label="TankKeeper areas" role="tablist">
      ${AREAS.map(
        (area) =>
          html`<button
            class="area"
            role="tab"
            data-area=${area.id}
            aria-selected=${area === open ? "true" : "false"}
            @click=${() => {
              this.openArea(area);
            }}
          >
            ${where === "bottom" ? html`<span class="pill">${icon(area.icon)}</span>` : icon(area.icon)}
            ${area.label}
          </button>`,
      )}
    </nav>`;
  }

  /** Tabs for the pages of the open area, when it has more than one. */
  private pages(): TemplateResult | typeof nothing {
    const area = areaOf(this.page);
    if (area.pages.length < 2) return nothing;
    return html`<nav class="pages" aria-label="${area.label} pages" role="tablist">
      ${area.pages.map(
        ([page, label]) =>
          html`<button
            class="tab"
            role="tab"
            data-tab=${page}
            aria-selected=${this.page === page ? "true" : "false"}
            @click=${() => (this.page = page)}
          >
            ${label}
          </button>`,
      )}
    </nav>`;
  }

  override render(): TemplateResult {
    return html`
      <header>
        ${this.narrow ? html`<ha-menu-button .hass=${this.hass} .narrow=${this.narrow}></ha-menu-button>` : nothing}
        <h1>TankKeeper</h1>
        ${this.narrow ? nothing : this.areas("top")}<span class="spacer"></span>${
          this.page === "overview"
            ? html`<tk-analyse .api=${this.api} ?narrow=${this.narrow}></tk-analyse>`
            : nothing
        }${helpButton()}${settingsButton(this.api)}
      </header>
      ${this.pages()}
      <main data-page=${this.page}>${this.view()}</main>
      ${this.narrow ? this.areas("bottom") : nothing}
    `;
  }
}

customElements.define("tankkeeper-panel", TankkeeperPanel);
