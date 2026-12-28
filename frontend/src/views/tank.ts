import {
  mdiAirFilter,
  mdiArrowUp,
  mdiBellOutline,
  mdiBottleTonicOutline,
  mdiCameraOutline,
  mdiChevronRight,
  mdiFish,
  mdiFishbowlOutline,
  mdiLightbulbOutline,
  mdiRobotOutline,
  mdiSprout,
  mdiTuneVariant,
  mdiWaterOutline,
} from "@mdi/js";
import { css, html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { TankkeeperApi } from "../api";
import { TkView, shared } from "../base";
import { BACK, CLOSE, DELETE, HISTORY, PENCIL, PLUS, textButton } from "../buttons";
import { lightRows, renderLightChart } from "../charts";
import {
  FILTER_FIELDS,
  MEDIA_FIELDS,
  dueText,
  FITTING_FIELDS,
  filterArgs,
  filterValues,
  fittingArg,
  fittingFrom,
  fittingValues,
  intervalText,
  mediaArg,
  mediaFrom,
  mediaValues,
} from "../filters";
import { isoDate } from "../format";
import { facts } from "../settings";
import "../tank-map";
import { type MoveDetail, ZONES, zoneLabel } from "../tank-map";
import "../tk-cloud";
import "./feeding";
import "../tk-form";
import "../tk-history";
import "../tk-menu";
import type { MenuItem } from "../tk-menu";
import type {
  CameraInfo,
  ClaudeSettings,
  Field,
  FilterFitting,
  FilterInfo,
  FeedingInfo,
  FilterMedia,
  Light,
  LightInfo,
  LightSchedule,
  Plan,
  Reminders,
  Status,
  TankFilter,
  TankInfo,
  Values,
} from "../types";

/** How many days of the light log the Light card charts. */
const LIGHT_DAYS = 30;

const STAGES: Record<string, string> = { cycling: "Cycling", cycled: "Cycled" };

const CONTENT_TYPES = ["plant", "rock", "wood", "substrate", "decoration", "fish", "other"];
const KIND_NAMES: Record<string, [string, string]> = {
  plant: ["Plant", "plants"],
  rock: ["Rock", "rocks"],
  wood: ["Wood", "wood"],
  substrate: ["Substrate", "substrates"],
  decoration: ["Decoration", "decorations"],
  fish: ["Fish", "fish"],
  other: ["Other", "other"],
};

const TANK_FIELDS: Field[] = [
  { name: "name", label: "Name", type: "text", required: true },
  { name: "volume_litres", keep: true, label: "Volume (litres)", type: "number" },
  {
    name: "dosing_volume_litres",
    keep: true,
    label: "Water volume for doses (litres)",
    type: "number",
  },
  { name: "temperature_c", keep: true, label: "Target temperature (°C)", type: "number" },
  { name: "stage", keep: true, label: "Stage", type: "select", options: ["cycling", "cycled"] },
  { name: "notes", label: "Notes", type: "textarea" },
];

const WATER_FIELDS: Field[] = [
  {
    name: "source",
    keep: true,
    label: "Values come from",
    type: "select",
    options: ["supplier", "tap_test"],
  },
  { name: "ph", keep: true, label: "pH", type: "number" },
  { name: "kh", keep: true, label: "KH (dKH)", type: "number" },
  { name: "gh", keep: true, label: "GH (dGH)", type: "number" },
  { name: "nitrate", keep: true, label: "Nitrate (mg/l)", type: "number" },
  { name: "phosphate", keep: true, label: "Phosphate (mg/l)", type: "number" },
  { name: "notes", label: "Notes", type: "textarea" },
];

const RULE_FIELDS: Field[] = [
  {
    name: "nitrogen_watch",
    keep: true,
    label: "Ammonia or nitrite Watch above (ppm)",
    type: "number",
  },
  { name: "nitrogen_act", keep: true, label: "Ammonia or nitrite Act above (ppm)", type: "number" },
  { name: "ph_watch", keep: true, label: "pH Watch under, while cycling", type: "number" },
  { name: "ph_act", keep: true, label: "pH Act under, while cycling", type: "number" },
  {
    name: "stall_watch_days",
    keep: true,
    label: "Stalled cycle Watch after (days)",
    type: "number",
    step: "1",
  },
  {
    name: "stall_act_days",
    keep: true,
    label: "Stalled cycle Act after (days)",
    type: "number",
    step: "1",
  },
  {
    name: "test_watch_days",
    keep: true,
    label: "Late test Watch after (days)",
    type: "number",
    step: "1",
  },
  {
    name: "test_act_days",
    keep: true,
    label: "Late test Act after (days)",
    type: "number",
    step: "1",
  },
  { name: "skip_watch", keep: true, label: "Skipped tasks for Watch", type: "number", step: "1" },
  { name: "skip_act", keep: true, label: "Skipped tasks for Act", type: "number", step: "1" },
  {
    name: "plan_watch_days",
    keep: true,
    label: "Plan ends within, for Watch (days)",
    type: "number",
    step: "1",
  },
  {
    name: "plan_act_days",
    keep: true,
    label: "Plan ends within, for Act (days)",
    type: "number",
    step: "1",
  },
];

const REMINDER_FIELDS: Field[] = [
  { name: "task_time", keep: true, label: "Tasks at", type: "time" },
  { name: "dose_time", keep: true, label: "Doses at", type: "time" },
  { name: "resend_time", keep: true, label: "Remind again at", type: "time" },
  { name: "notify", label: "Reminders go to, one notify service a line", type: "list" },
  { name: "status_notify", label: "Status alerts go to, one notify service a line", type: "list" },
];

const CAMERA_FIELDS: Field[] = [
  { name: "camera", label: "Camera entity, such as a Tapo C100", type: "text" },
  { name: "check_time", label: "Daily check at, only while a light is on", type: "time" },
  { name: "after_test", label: "Check after each test", type: "checkbox" },
  { name: "alerts", label: "Alert me about issues", type: "checkbox" },
  { name: "keep_days", keep: true, label: "Keep photos for (days)", type: "number", step: "1" },
  { name: "check_plants", label: "Check plant health", type: "checkbox" },
  { name: "check_fish", label: "Check fish health", type: "checkbox" },
  { name: "thorough_days", label: "Thorough check on", type: "weekdays" },
];

const AGENT: Field = {
  name: "agent",
  label: "Conversation agent TankKeeper chats through",
  type: "text",
};
const CLAUDE_FIELDS: Field[] = [
  AGENT,
  { name: "ai_task", label: "AI task entity for review comments", type: "text" },
  {
    name: "review_on",
    label: "Review after: test, task, status, contents, products or problem, one a line",
    type: "list",
  },
  { name: "comments", label: "Claude comments on reviews", type: "checkbox" },
  { name: "daily_time", label: "Daily review at", type: "time" },
  {
    name: "daily_cap",
    keep: true,
    label: "Claude comments a day, at most",
    type: "number",
    step: "1",
  },
];
const CHAT_AGENT: Field = {
  name: "chat_agent",
  label: "Conversation agent the chat uses",
  type: "text",
};

const LIGHT_FIELDS: Field[] = [
  { name: "model", keep: true, label: "Make and model", type: "text" },
  { name: "on", keep: true, label: "On at", type: "time" },
  { name: "off", keep: true, label: "Off at", type: "time" },
  { name: "brightness_pct", label: "Brightness (%)", type: "number", step: "1" },
  {
    name: "ramp_minutes",
    keep: true,
    label: "Fade in and out (minutes)",
    type: "number",
    step: "1",
  },
];

const CONTENT_FIELDS: Field[] = [
  { name: "type", label: "Kind", type: "select", options: CONTENT_TYPES, required: true },
  { name: "name", label: "Name", type: "text", required: true },
  { name: "count", keep: true, label: "How many", type: "number", step: "1" },
  { name: "zone", label: "Place, seen from above", type: "select", options: Object.keys(ZONES) },
  { name: "where", label: "Where, in your words", type: "text" },
  { name: "aliases", label: "Other names, one a line", type: "list" },
  { name: "added", keep: true, label: "Added", type: "date" },
  { name: "notes", label: "Notes", type: "textarea" },
];

const PRODUCT_FIELDS: Field[] = [
  { name: "name", label: "Name", type: "text", required: true },
  { name: "purpose", keep: true, label: "What it is for", type: "text" },
  { name: "label_amount_ml", keep: true, label: "Label dose (ml)", type: "number" },
  { name: "label_per_litres", keep: true, label: "Label dose is for (litres)", type: "number" },
  { name: "label_frequency", keep: true, label: "Label says how often", type: "text" },
  { name: "your_dose", label: "Your dose", type: "text" },
  { name: "notes", label: "Notes", type: "textarea" },
  { name: "links", label: "Links, one a line", type: "list" },
];

/** A record in the contents or products list. */
interface Item {
  id: string;
  removed?: string | null;
  [key: string]: unknown;
}

interface LabelDose {
  amount_ml?: number;
  per_litres?: number;
  frequency?: string;
}

/** A group of settings: shown as facts, and edited in place with one tool. */
interface Card {
  id: string;
  title: string;
  icon: string;
  fields: Field[];
  /** What the card shows, when it shows more than the form edits. */
  shown?: Field[];
  values: object;
  collection: string;
  recordId: string;
  tool: string;
  args?: Values;
  /** Fields whose emptied value is sent as null. */
  nullable?: string[];
  /** A note shown above the facts. */
  note?: string;
}

interface Loaded {
  tank: TankInfo;
  settings: Record<string, number>;
  reminders: Reminders;
  lights: LightInfo;
  filters: FilterInfo;
  feeding: FeedingInfo;
  camera: CameraInfo;
  claude: ClaudeSettings;
  contents: Item[];
  products: Item[];
}

const SECTIONS: [string, string, string][] = [
  ["contents", "Contents", mdiSprout],
  ["products", "Products", mdiBottleTonicOutline],
  ["filters", "Filters", mdiAirFilter],
  ["feeding", "Feeding", mdiFish],
  ["tank", "Tank", mdiFishbowlOutline],
  ["water", "Tap water", mdiWaterOutline],
  ["lights", "Lights", mdiLightbulbOutline],
  ["limits", "Limits", mdiTuneVariant],
  ["notifications", "Notifications", mdiBellOutline],
  ["camera", "Camera", mdiCameraOutline],
  ["claude", "Claude", mdiRobotOutline],
];
const IN_TANK = new Set(["contents", "products", "filters"]);

function str(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function kindName(type: unknown): string {
  return KIND_NAMES[str(type)]?.[0] ?? str(type);
}

function labelDose(item: Item): string {
  const dose = item.label_dose as LabelDose | null | undefined;
  if (dose === null || dose === undefined) return "";
  const here =
    item.label_dose_for_tank_ml === undefined
      ? ""
      : ` (${str(item.label_dose_for_tank_ml)} ml here)`;
  return `${str(dose.amount_ml)} ml per ${str(dose.per_litres)} l, ${str(dose.frequency)}${here}`;
}

/** A product with its label dose in the fields the form edits. */
function productValues(item: Item): Values {
  const dose = (item.label_dose ?? {}) as LabelDose;
  return {
    ...item,
    label_amount_ml: dose.amount_ml,
    label_per_litres: dose.per_litres,
    label_frequency: dose.frequency,
  };
}

/** The values with each emptied nullable field as null. */
function nulled(values: Values, nullable: string[]): Values {
  const out: Values = { ...values };
  for (const name of nullable) if (out[name] === "") out[name] = null;
  return out;
}

/** The schedule the helpers hold, with "?" for a helper that holds no time. */
function helperSchedule(schedule: LightSchedule): string {
  const parts = [`${schedule.on ?? "?"} to ${schedule.off ?? "?"}`];
  if (schedule.brightness_pct !== null) parts.push(`${String(schedule.brightness_pct)}%`);
  if (schedule.ramp_minutes !== null) parts.push(`${String(schedule.ramp_minutes)} min ramp`);
  return parts.join(", ");
}

/**
 * The tank: what is in it, the products and every setting. A desktop picks a section from a side nav; a phone shows
 * the tank and two lists, and opens a section on its own page. Settings are edited in place, one group at a time.
 */
export class TkTank extends TkView {
  static override properties = {
    ...TkView.properties,
    narrow: { type: Boolean },
    data: { state: true },
    section: { state: true },
    editing: { state: true },
    kind: { state: true },
    removedContents: { state: true },
    removedProducts: { state: true },
  };

  static override styles = [
    shared,
    css`
      .layout {
        display: grid;
        grid-template-columns: 220px minmax(0, 1fr);
        gap: var(--tk-space-4, 16px);
        align-items: start;
      }
      nav {
        display: grid;
        gap: 2px;
        position: sticky;
        top: 0;
      }
      @media (max-width: 760px) {
        .layout {
          grid-template-columns: minmax(0, 1fr);
        }
        nav {
          position: static;
          grid-auto-flow: column;
          grid-auto-columns: max-content;
          overflow-x: auto;
        }
      }
      nav button,
      .list button {
        display: flex;
        align-items: center;
        gap: var(--tk-space-3, 12px);
        width: 100%;
        min-height: 44px;
        text-align: left;
        color: var(--primary-text-color);
        background: transparent;
        border: 0;
      }
      nav button[aria-current="page"] {
        background: var(--tk-accent-soft, var(--secondary-background-color));
        color: var(--tk-accent-text, var(--primary-color));
      }
      nav .count {
        margin-left: auto;
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, inherit);
      }
      ha-svg-icon {
        --mdc-icon-size: 20px;
        color: var(--secondary-text-color);
        flex: none;
      }
      .hero h2 {
        margin: 0;
      }
      .list {
        padding: 0;
      }
      .list li {
        padding: 0;
      }
      .list button {
        padding: var(--tk-space-3, 12px) var(--tk-space-4, 16px);
        border-radius: 0;
      }
      .list .text {
        display: grid;
        flex: 1;
        min-width: 0;
      }
      .list .sub {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, inherit);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .group {
        margin: var(--tk-space-4, 16px) var(--tk-space-1, 4px) var(--tk-space-2, 8px);
        color: var(--secondary-text-color);
        font: var(--tk-type-label, inherit);
      }
      .head ha-svg-icon {
        color: var(--tk-accent-text, var(--primary-color));
      }
      .tools {
        display: flex;
        flex-wrap: wrap;
        gap: var(--tk-space-2, 8px);
        align-items: center;
        margin-bottom: var(--tk-space-3, 12px);
      }
      .scroll {
        overflow-x: auto;
      }
      table {
        border-collapse: collapse;
        width: 100%;
      }
      th,
      td {
        text-align: left;
        padding: var(--tk-space-2, 8px);
        border-bottom: 1px solid var(--divider-color);
        vertical-align: middle;
      }
      th {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, inherit);
      }
      .back {
        margin-bottom: var(--tk-space-3, 12px);
      }
      td.date {
        white-space: nowrap;
      }
      .tools {
        margin-top: var(--tk-space-3, 12px);
      }
      td.number {
        text-align: right;
        white-space: nowrap;
      }
      td.menu {
        width: 48px;
        padding: 0;
      }
      tr.removed td {
        color: var(--secondary-text-color);
      }
      .empty {
        display: grid;
        justify-items: center;
        gap: var(--tk-space-2, 8px);
        padding: var(--tk-space-5, 24px) 0;
        text-align: center;
      }
      .empty ha-svg-icon {
        --mdc-icon-size: 40px;
      }
      .filter + .filter {
        margin-top: var(--tk-space-4, 16px);
      }
      .filter .care {
        display: grid;
        gap: var(--tk-space-1, 4px);
        margin: var(--tk-space-2, 8px) 0;
        padding: 0;
        list-style: none;
      }
      .care .late {
        color: var(--error-color);
      }
      .light {
        padding: var(--tk-space-3, 12px) 0;
        border-top: 1px solid var(--divider-color);
      }
    `,
  ];

  declare narrow: boolean;
  declare data: Loaded | undefined;
  /** The open section. A desktop shows Contents without one; a phone shows the lists. */
  declare section: string | undefined;
  /** The settings group whose form is open. */
  declare editing: string | undefined;
  /** The kind the contents are filtered by, or "" for all. */
  declare kind: string;
  declare removedContents: boolean;
  declare removedProducts: boolean;

  constructor() {
    super();
    this.narrow = false;
    this.data = undefined;
    this.section = undefined;
    this.editing = undefined;
    this.kind = "";
    this.removedContents = false;
    this.removedProducts = false;
  }

  protected override reloadOn(): string[] {
    return ["api", "removedContents", "removedProducts"];
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const today = isoDate(new Date(), api.timeZone);
    const [tank, status, plan, lights, filters, feeding, camera, claude, contents, products] =
      await Promise.all([
        api.call<TankInfo>("get_tank"),
        api.call<Status>("get_status"),
        api.call<Plan & { reminders: Reminders }>("get_plan", { start: today, end: today }),
        api.call<LightInfo>("get_light", { days: LIGHT_DAYS }),
        api.call<FilterInfo>("get_filter"),
        api.call<FeedingInfo>("get_feeding"),
        api.call<CameraInfo>("get_camera"),
        api.call<ClaudeSettings>("get_claude"),
        api.call<{ contents: Item[] }>("list_contents", { include_removed: this.removedContents }),
        api.call<{ products: Item[] }>("list_products", { include_removed: this.removedProducts }),
      ]);
    return () => {
      this.data = {
        tank,
        settings: status.settings,
        reminders: plan.reminders,
        lights,
        filters,
        feeding,
        camera,
        claude,
        contents: contents.contents,
        products: products.products,
      };
    };
  }

  private open(section: string | undefined): void {
    this.section = section;
    this.editing = undefined;
    this.error = "";
  }

  private edit(id: string | undefined): void {
    this.error = "";
    this.editing = id;
  }

  /** Call a tool that changes a record. Returns whether it worked. */
  private async change(tool: string, args: Values): Promise<boolean> {
    const done = await this.run((api) => api.call(tool, args));
    if (done) this.changed();
    return done;
  }

  private async saveCard(card: Card, values: Values): Promise<void> {
    const changed = nulled(values, card.nullable ?? []);
    if (Object.keys(changed).length === 0) {
      this.editing = undefined;
      return;
    }
    if (await this.change(card.tool, { ...card.args, ...changed })) this.editing = undefined;
  }

  private async saveRecord(tool: string, values: Values, id?: [string, string]): Promise<boolean> {
    if (Object.keys(values).length === 0) return true;
    const args = id === undefined ? values : { [id[0]]: id[1], ...values };
    return this.change(tool, args);
  }

  // Summaries

  private count(section: string, data: Loaded): number | undefined {
    if (section === "contents") return this.active(data.contents).length;
    if (section === "products") return this.active(data.products).length;
    if (section === "lights") return data.lights.lights.length;
    if (section === "filters") return data.filters.filters.length;
    return undefined;
  }

  private active(items: Item[]): Item[] {
    return items.filter((item) => typeof item.removed !== "string");
  }

  private summary(section: string, data: Loaded): string {
    const tank = data.tank.tank;
    const water = data.tank.water ?? {};
    switch (section) {
      case "contents": {
        const items = this.active(data.contents);
        if (items.length === 0) return "Nothing yet";
        return CONTENT_TYPES.map((type) => {
          const count = items.filter((item) => item.type === type).length;
          const [one, many] = KIND_NAMES[type] ?? [type, type];
          return count === 0 ? "" : plural(count, one.toLowerCase(), many);
        })
          .filter((part) => part !== "")
          .join(" · ");
      }
      case "products":
        return plural(this.active(data.products).length, "product", "products");
      case "tank":
        return [
          `${str(tank.volume_litres)} L`,
          tank.temperature_c === null ? "" : `${str(tank.temperature_c)} °C`,
        ]
          .filter((part) => part !== "")
          .join(" · ");
      case "water": {
        const parts = [
          ["pH", water.ph],
          ["KH", water.kh],
          ["GH", water.gh],
        ]
          .filter(([, value]) => typeof value === "number")
          .map(([name, value]) => `${str(name)} ${str(value)}`);
        return parts.length === 0 ? "Not set" : parts.join(" · ");
      }
      case "filters":
        return data.filters.filters.length === 0
          ? "No filters yet"
          : data.filters.filters.map((filter) => filter.name).join(", ");
      case "feeding":
        return data.feeding.enabled ? plural(data.feeding.meals.length, "meal", "meals") : "Off";
      case "lights":
        return data.lights.lights.length === 0
          ? "No lights yet"
          : data.lights.lights.map((light) => light.model).join(", ");
      case "limits": {
        const { nitrogen_watch: watch, nitrogen_act: act } = data.settings;
        return `Ammonia or nitrite ${str(watch)} / ${str(act)} ppm`;
      }
      case "notifications":
        return `Tasks ${data.reminders.task_time} · Doses ${data.reminders.dose_time}`;
      case "camera":
        return data.camera.camera ?? "No camera";
      default:
        return data.claude.agent ?? "No agent";
    }
  }

  // Navigation

  private renderNav(data: Loaded, shown: string): TemplateResult {
    return html`<nav aria-label="Tank">
      ${SECTIONS.map(([id, label, path]) => {
        const count = this.count(id, data);
        return html`<button
          data-section=${id}
          aria-current=${id === shown ? "page" : "false"}
          @click=${() => {
            this.open(id);
          }}
        >
          <ha-svg-icon .path=${path}></ha-svg-icon><span>${label}</span>
          ${count === undefined ? nothing : html`<span class="count">${count}</span>`}
        </button>`;
      })}
    </nav>`;
  }

  private renderList(
    data: Loaded,
    className: string,
    ids: [string, string, string][],
  ): TemplateResult {
    return html`<ul class="list ${className}">
      ${ids.map(
        ([id, label, path]) =>
          html`<li>
            <button
              data-section=${id}
              @click=${() => {
                this.open(id);
              }}
            >
              <ha-svg-icon .path=${path}></ha-svg-icon>
              <span class="text"
                ><strong>${label}</strong><span class="sub">${this.summary(id, data)}</span></span
              >
              <ha-svg-icon .path=${mdiChevronRight}></ha-svg-icon>
            </button>
          </li>`,
      )}
    </ul>`;
  }

  private renderLists(data: Loaded): TemplateResult {
    const tank = data.tank.tank;
    const stage = STAGES[str(tank.stage)] ?? "";
    return html`<div class="card hero">
        <h2>${tank.name}</h2>
        <div class="muted">
          ${[`${str(tank.volume_litres)} L`, stage].filter((part) => part !== "").join(" · ")}
        </div>
      </div>
      <div class="group">In the tank</div>
      <div class="card list-card">
        ${this.renderList(
          data,
          "in-tank",
          SECTIONS.filter(([id]) => IN_TANK.has(id)),
        )}
      </div>
      <div class="group">Settings</div>
      <div class="card list-card">
        ${this.renderList(
          data,
          "settings",
          SECTIONS.filter(([id]) => !IN_TANK.has(id)),
        )}
      </div>`;
  }

  // Sections

  private renderSection(id: string, data: Loaded): TemplateResult {
    switch (id) {
      case "contents":
        return this.renderContents(data);
      case "products":
        return this.renderProducts(data);
      case "lights":
        return this.renderLights(data);
      case "filters":
        return this.renderFilters(data);
      case "feeding":
        return html`<tk-feeding .api=${this.api}></tk-feeding>`;
      case "claude":
        return html`${this.renderCard(this.card(id, data))} <tk-cloud .api=${this.api}></tk-cloud>`;
      default:
        return this.renderCard(this.card(id, data));
    }
  }

  private card(id: string, data: Loaded): Card {
    const title = SECTIONS.find(([section]) => section === id) ?? ["", "", ""];
    const base = { id, title: title[1], icon: title[2] };
    switch (id) {
      case "tank":
        return {
          ...base,
          fields: TANK_FIELDS,
          values: data.tank.tank,
          collection: "tank",
          recordId: "tank",
          tool: "set_tank",
        };
      case "water":
        return {
          ...base,
          fields: WATER_FIELDS,
          values: data.tank.water ?? {},
          collection: "water",
          recordId: "water",
          tool: "set_water",
        };
      case "limits":
        return {
          ...base,
          fields: RULE_FIELDS,
          values: data.settings,
          collection: "settings",
          recordId: "rules",
          tool: "set_rules",
        };
      case "notifications":
        return {
          ...base,
          fields: REMINDER_FIELDS,
          values: data.reminders,
          collection: "settings",
          recordId: "reminders",
          tool: "set_reminders",
        };
      case "camera":
        return {
          ...base,
          fields: CAMERA_FIELDS,
          values: data.camera,
          collection: "settings",
          recordId: "camera",
          tool: "set_camera",
          nullable: ["camera", "check_time"],
          note: "Each check sends the photo to Anthropic through the AI task entity, uses paid API calls and counts toward Claude's comments a day.",
        };
      default:
        return {
          ...base,
          fields: CLAUDE_FIELDS,
          shown: [AGENT, CHAT_AGENT, ...CLAUDE_FIELDS.slice(1)],
          values: data.claude,
          collection: "settings",
          recordId: "claude",
          tool: "set_claude",
          nullable: ["agent", "ai_task", "daily_time"],
          note: data.claude.model_note,
        };
    }
  }

  private editButtons(id: string): TemplateResult {
    return this.editing === id
      ? textButton({
          icon: CLOSE,
          label: "Cancel",
          className: "cancel",
          disabled: this.busy,
          onClick: () => {
            this.edit(undefined);
          },
        })
      : textButton({
          icon: PENCIL,
          label: "Edit",
          className: "edit",
          disabled: this.busy,
          onClick: () => {
            this.edit(id);
          },
        });
  }

  private renderForm(card: Card): TemplateResult {
    return html`<tk-form
      .fields=${card.fields}
      .values=${card.values}
      .busy=${this.busy}
      .error=${this.error}
      @tk-save=${(event: CustomEvent<Values>) => void this.saveCard(card, event.detail)}
    ></tk-form>`;
  }

  private renderCard(card: Card): TemplateResult {
    return html`<section id=${card.id}>
      <div class="head">
        <ha-svg-icon .path=${card.icon}></ha-svg-icon>
        <h2 class="grow">${card.title}</h2>
        ${this.editButtons(card.id)}
      </div>
      ${this.renderTopError()}
      ${
        this.editing === card.id
          ? this.renderForm(card)
          : html`${card.note ? html`<p class="muted">${card.note}</p>` : nothing}
            ${facts(card.shown ?? card.fields, card.values)}
            ${this.historyDetails(card.collection, card.recordId)}`
      }
    </section>`;
  }

  private renderLight(light: Light, today: string): TemplateResult {
    const { schedule, automation } = light;
    const id = `light:${light.id}`;
    const card: Card = {
      id,
      title: light.model,
      icon: mdiLightbulbOutline,
      fields: LIGHT_FIELDS,
      values: light,
      collection: "lights",
      recordId: light.id,
      tool: "set_light",
      args: { action: "update", light_id: light.id },
    };
    return html`<div class="light" data-light=${light.id}>
      <div class="row">
        <strong class="grow">${light.model}</strong>
        <span class="muted">${light.state ?? "unknown"}</span>
        ${this.editButtons(id)}
      </div>
      ${
        this.editing === id
          ? this.renderForm(card)
          : html`${
                schedule === null
                  ? html`<div><strong>Needs helpers</strong></div>
                      <div class="muted">
                        Should run ${light.on} to
                        ${light.off}${light.brightness_pct === null ? "" : `, ${String(light.brightness_pct)}%`}
                      </div>`
                  : html`<div>${helperSchedule(schedule)}</div>`
              }
              ${
                automation === null
                  ? nothing
                  : html`<div class="muted">
                      Automation
                      ${
                        automation.id === null
                          ? automation.entity_id
                          : html`<a
                              class="automation"
                              href=${`/config/automation/edit/${automation.id}`}
                              >${automation.entity_id}</a
                            >`
                      }
                      (${automation.state ?? "missing"})
                    </div>`
              }
              <div class="muted">Today ${light.today.on} to ${light.today.off}</div>
              ${light.problems.map((problem) => html`<div class="error">${problem}</div>`)}
              ${renderLightChart(lightRows(light.on_periods, today, LIGHT_DAYS, this.api?.timeZone))}
              ${this.historyDetails("lights", light.id)}`
      }
    </div>`;
  }

  private renderLights(data: Loaded): TemplateResult {
    const lights = data.lights;
    return html`<section id="lights">
      <div class="head">
        <ha-svg-icon .path=${mdiLightbulbOutline}></ha-svg-icon>
        <h2 class="grow">Lights</h2>
      </div>
      ${this.renderTopError()}
      ${
        lights.lights.length === 0
          ? html`<div class="empty">
              <ha-svg-icon .path=${mdiLightbulbOutline}></ha-svg-icon>
              <p class="muted">No lights yet. Ask Claude to add your light.</p>
            </div>`
          : repeat(
              lights.lights,
              (light) => light.id,
              (light) => this.renderLight(light, lights.today),
            )
      }
    </section>`;
  }

  private setFilter(args: Values): Promise<boolean> {
    return this.saveRecord("set_filter", args);
  }

  /** Change a filter's media: set_filter takes the whole list. */
  private setMedia(filter: TankFilter, media: Values[]): Promise<boolean> {
    return this.setFilter({ action: "update", filter_id: filter.id, media });
  }

  /** Change a filter's fittings: set_filter takes the whole list. */
  private setFittings(filter: TankFilter, fittings: Values[]): Promise<boolean> {
    return this.setFilter({ action: "update", filter_id: filter.id, fittings });
  }

  private fittingMenu(filter: TankFilter, fitting: FilterFitting): MenuItem[] {
    return [
      {
        icon: PENCIL,
        label: "Edit",
        className: "edit-fitting",
        onClick: () => {
          this.openDialog(`edit-fitting:${filter.id}:${fitting.id}`);
        },
      },
      {
        icon: DELETE,
        label: "Remove",
        className: "remove-fitting",
        confirm: `Remove ${fitting.name} from ${filter.name}?`,
        onClick: () =>
          void this.setFittings(
            filter,
            filter.fittings.filter((other) => other.id !== fitting.id).map(fittingArg),
          ),
      },
    ];
  }

  private mediaMenu(filter: TankFilter, media: FilterMedia, index: number): MenuItem[] {
    const others = filter.media.filter((other) => other.id !== media.id).map(mediaArg);
    const items: MenuItem[] = [
      {
        icon: PENCIL,
        label: "Edit",
        className: "edit-media",
        onClick: () => {
          this.openDialog(`edit-media:${filter.id}:${media.id}`);
        },
      },
    ];
    const previous = filter.media[index - 1];
    if (previous !== undefined) {
      items.push({
        icon: mdiArrowUp,
        label: "Move up",
        className: "move-up",
        onClick: () => {
          const order = filter.media.map(mediaArg);
          order.splice(index - 1, 2, mediaArg(media), mediaArg(previous));
          void this.setMedia(filter, order);
        },
      });
    }
    items.push({
      icon: DELETE,
      label: "Remove",
      className: "remove-media",
      confirm: `Remove ${media.name} from ${filter.name}?`,
      onClick: () => void this.setMedia(filter, others),
    });
    return items;
  }

  private filterMenu(filter: TankFilter): MenuItem[] {
    return [
      {
        icon: PENCIL,
        label: "Edit",
        className: "edit",
        onClick: () => {
          this.openDialog(`edit-filter:${filter.id}`);
        },
      },
      {
        icon: PLUS,
        label: "Add media",
        className: "add-media",
        onClick: () => {
          this.openDialog(`add-media:${filter.id}`);
        },
      },
      {
        icon: PLUS,
        label: "Add a fitting",
        className: "add-fitting",
        onClick: () => {
          this.openDialog(`add-fitting:${filter.id}`);
        },
      },
      {
        icon: HISTORY,
        label: "History",
        className: "history",
        onClick: () => {
          this.toggleHistory("filters", filter.id);
        },
      },
      {
        icon: DELETE,
        label: "Remove",
        className: "remove",
        confirm: `Remove the filter ${filter.name}?`,
        onClick: () => void this.setFilter({ action: "remove", filter_id: filter.id }),
      },
    ];
  }

  private renderFilter(filter: TankFilter): TemplateResult {
    const own = filter.care.filter((item) => item.media_id === null && item.fitting_id === null);
    const about = [
      filter.type.replace("_", " "),
      filter.flow_lph === null ? "" : `${String(filter.flow_lph)} L/h`,
      `since ${filter.set_up}`,
      filter.flow === null ? "" : `flow ${filter.flow} at the last check`,
    ];
    return html`<div class="card filter" data-filter=${filter.id}>
      <div class="row">
        <strong class="grow">${filter.name}</strong>
        ${textButton({
          icon: PLUS,
          label: "Record filter care",
          className: "record-care",
          disabled: this.busy,
          onClick: () => {
            this.openDialog(`care:${filter.id}`);
          },
        })}
        <tk-menu .items=${this.filterMenu(filter)} ?disabled=${this.busy}></tk-menu>
      </div>
      <div class="muted">${about.filter((part) => part !== "").join(" · ")}</div>
      ${filter.notes ? html`<p class="muted">${filter.notes}</p>` : nothing}
      <ul class="care">
        ${own.map(
          (item) =>
            html`<li data-care=${item.care} class=${item.due}>
              ${item.text}, ${intervalText(item)}: ${dueText(item)}
            </li>`,
        )}
      </ul>
      ${
        filter.media.length === 0
          ? html`<p class="muted">No media yet.</p>`
          : html`<div class="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Media, in flow order</th>
                    <th>Kind</th>
                    <th>Clean</th>
                    <th>Replace</th>
                    <th>Next</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${repeat(
                    filter.media,
                    (media) => media.id,
                    (media, index) => this.mediaRow(filter, media, index),
                  )}
                </tbody>
              </table>
            </div>`
      }
      ${
        filter.fittings.length === 0
          ? nothing
          : html`<div class="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Fittings</th>
                    <th>Clean</th>
                    <th>Next</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${repeat(
                    filter.fittings,
                    (fitting) => fitting.id,
                    (fitting) => this.fittingRow(filter, fitting),
                  )}
                </tbody>
              </table>
            </div>`
      }
      ${this.historyPanel("filters", filter.id)}
      ${this.careDialog({
        key: `care:${filter.id}`,
        filter,
        tasks: [],
        save: (args) => this.saveRecord("record_filter_check", args),
      })}
      ${this.formDialog({
        key: `edit-filter:${filter.id}`,
        className: "edit",
        heading: `Edit ${filter.name}`,
        fields: FILTER_FIELDS,
        values: filterValues(filter),
        save: (values) => {
          const args = filterArgs(values, filter);
          return Object.keys(args).length === 0
            ? Promise.resolve(true)
            : this.setFilter({ action: "update", filter_id: filter.id, ...args });
        },
      })}
      ${this.formDialog({
        key: `add-media:${filter.id}`,
        className: "add-media",
        heading: `Add media to ${filter.name}`,
        fields: MEDIA_FIELDS,
        submitLabel: "Add",
        submitIcon: PLUS,
        save: (values) => this.setMedia(filter, [...filter.media.map(mediaArg), mediaFrom(values)]),
      })}
      ${this.formDialog({
        key: `add-fitting:${filter.id}`,
        className: "add-fitting",
        heading: `Add a fitting to ${filter.name}`,
        fields: FITTING_FIELDS,
        submitLabel: "Add",
        submitIcon: PLUS,
        save: (values) =>
          this.setFittings(filter, [...filter.fittings.map(fittingArg), fittingFrom(values)]),
      })}
    </div>`;
  }

  private fittingRow(filter: TankFilter, fitting: FilterFitting): TemplateResult {
    const next = filter.care.find((item) => item.fitting_id === fitting.id);
    return html`<tr data-fitting=${fitting.id}>
      <td>${fitting.name}</td>
      <td>${intervalText(fitting.clean)}</td>
      <td class=${next?.due ?? ""}>${next === undefined ? "" : dueText(next)}</td>
      <td class="menu">
        <tk-menu .items=${this.fittingMenu(filter, fitting)} ?disabled=${this.busy}></tk-menu>
        ${this.formDialog({
          key: `edit-fitting:${filter.id}:${fitting.id}`,
          className: "edit-fitting",
          heading: `Edit ${fitting.name}`,
          fields: FITTING_FIELDS,
          values: fittingValues(fitting),
          save: (values) =>
            Object.keys(values).length === 0
              ? Promise.resolve(true)
              : this.setFittings(
                  filter,
                  filter.fittings.map((other) =>
                    other.id === fitting.id ? fittingFrom(values, fitting) : fittingArg(other),
                  ),
                ),
        })}
      </td>
    </tr>`;
  }

  private mediaRow(filter: TankFilter, media: FilterMedia, index: number): TemplateResult {
    const next = filter.care.find((item) => item.media_id === media.id);
    return html`<tr data-media=${media.id}>
      <td>${media.name}</td>
      <td>${media.kind}</td>
      <td>${intervalText(media.clean)}</td>
      <td>${intervalText(media.replace)}</td>
      <td class=${next?.due ?? ""}>
        ${next === undefined ? "" : `${next.text}: ${dueText(next)}`}
      </td>
      <td class="menu">
        <tk-menu .items=${this.mediaMenu(filter, media, index)} ?disabled=${this.busy}></tk-menu>
        ${this.formDialog({
          key: `edit-media:${filter.id}:${media.id}`,
          className: "edit-media",
          heading: `Edit ${media.name}`,
          fields: MEDIA_FIELDS,
          values: mediaValues(media),
          save: (values) =>
            Object.keys(values).length === 0
              ? Promise.resolve(true)
              : this.setMedia(
                  filter,
                  filter.media.map((other) =>
                    other.id === media.id ? mediaFrom(values, media) : mediaArg(other),
                  ),
                ),
        })}
      </td>
    </tr>`;
  }

  private renderFilters(data: Loaded): TemplateResult {
    const { filters, cycling } = data.filters;
    const add = this.addButton("add-filter", "filter");
    return html`<section id="filters">
      <div class="head">
        <ha-svg-icon .path=${mdiAirFilter}></ha-svg-icon>
        <h2 class="grow">Filters</h2>
        ${filters.length === 0 ? nothing : add}
      </div>
      ${this.renderTopError()}
      ${
        filters.length === 0
          ? html`<div class="empty">
              <ha-svg-icon .path=${mdiAirFilter}></ha-svg-icon>
              <p class="muted">No filters yet.</p>
              ${add}
            </div>`
          : html`<p class="muted">
                Empty days take a general suggestion for the kind of media or fitting. Change them
                to match the maker's
                manual.${cycling ? " Biological media is left alone while the tank cycles." : ""}
              </p>
              ${repeat(
                filters,
                (filter) => filter.id,
                (filter) => this.renderFilter(filter),
              )}`
      }
      ${this.formDialog({
        key: "add-filter",
        className: "add",
        heading: "Add a filter",
        fields: FILTER_FIELDS,
        submitLabel: "Add",
        submitIcon: PLUS,
        save: (values) => this.setFilter({ action: "add", ...filterArgs(values) }),
      })}
    </section>`;
  }

  private menu(item: Item, collection: string, noun: string, remove: () => void): MenuItem[] {
    const items: MenuItem[] = [];
    const removed = typeof item.removed === "string";
    if (!removed) {
      items.push({
        icon: PENCIL,
        label: "Edit",
        className: "edit",
        onClick: () => {
          this.openDialog(`edit:${item.id}`);
        },
      });
    }
    items.push({
      icon: HISTORY,
      label: "History",
      className: "history",
      onClick: () => {
        this.toggleHistory(collection, item.id);
      },
    });
    if (!removed) {
      items.push({
        icon: DELETE,
        label: "Remove",
        className: "remove",
        confirm: `Remove the ${noun} ${str(item.name)}?`,
        onClick: remove,
      });
    }
    return items;
  }

  /** A row's history, across the table, while its history is open. */
  private historyRow(
    collection: string,
    item: Item,
    columns: number,
  ): TemplateResult | typeof nothing {
    if (!this.openHistories.has(`${collection}/${item.id}`)) return nothing;
    return html`<tr class="history">
      <td colspan=${columns}>${this.historyPanel(collection, item.id)}</td>
    </tr>`;
  }

  private showRemoved(checked: boolean, set: (checked: boolean) => void): TemplateResult {
    return html`<label class="muted"
      ><input
        type="checkbox"
        class="show-removed"
        .checked=${checked}
        @change=${(event: Event) => {
          set((event.target as HTMLInputElement).checked);
        }}
      />
      Show removed</label
    >`;
  }

  private addButton(key: string, noun: string): TemplateResult {
    return textButton({
      icon: PLUS,
      label: `Add ${noun}`,
      className: "add",
      disabled: this.busy,
      onClick: () => {
        this.openDialog(key);
      },
    });
  }

  private renderContents(data: Loaded): TemplateResult {
    const items = data.contents;
    const kinds = CONTENT_TYPES.filter((type) => items.some((item) => item.type === type));
    const kind = kinds.includes(this.kind) ? this.kind : "";
    const shown = items.filter((item) => kind === "" || item.type === kind);
    const empty = this.active(items).length === 0 && !this.removedContents;
    return html`<section id="contents">
      <div class="head">
        <ha-svg-icon .path=${mdiSprout}></ha-svg-icon>
        <h2 class="grow">Contents</h2>
        ${empty ? nothing : this.addButton("add-content", "content")}
      </div>
      ${this.renderTopError()}
      ${
        empty
          ? html`<div class="empty">
              <ha-svg-icon .path=${mdiSprout}></ha-svg-icon>
              <p class="muted">Nothing in the tank yet.</p>
              ${this.addButton("add-content", "content")}
              ${this.showRemoved(this.removedContents, (checked) => {
                this.removedContents = checked;
              })}
            </div>`
          : html`<tk-tank-map
                .items=${this.active(items)}
                ?disabled=${this.busy}
                @tk-move=${(event: CustomEvent<MoveDetail>) =>
                  void this.change("update_content", {
                    content_id: event.detail.id,
                    zone: event.detail.zone,
                  })}
              ></tk-tank-map>
              <div class="tools">
                <select
                  class="kind-filter"
                  aria-label="Kind"
                  .value=${kind}
                  @change=${(event: Event) => {
                    this.kind = (event.target as HTMLSelectElement).value;
                  }}
                >
                  <option value="" ?selected=${kind === ""}>All kinds</option>
                  ${kinds.map(
                    (type) =>
                      html`<option value=${type} ?selected=${kind === type}>
                        ${kindName(type)}
                      </option>`,
                  )}
                </select>
                ${this.showRemoved(this.removedContents, (checked) => {
                  this.removedContents = checked;
                })}
              </div>
              <div class="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Kind</th>
                      <th>Qty</th>
                      <th>Where</th>
                      <th>Added</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${repeat(
                      shown,
                      (item) => item.id,
                      (item) => this.contentRow(item),
                    )}
                  </tbody>
                </table>
              </div>`
      }
      ${this.formDialog({
        key: "add-content",
        className: "add",
        heading: "Add to the tank",
        fields: CONTENT_FIELDS,
        submitLabel: "Add",
        submitIcon: PLUS,
        save: (values) => this.saveRecord("add_content", nulled(values, ["zone"])),
      })}
    </section>`;
  }

  private contentRow(item: Item): TemplateResult {
    const removed = typeof item.removed === "string";
    const place = [zoneLabel(item.zone), str(item.where)];
    return html`<tr data-id=${item.id} class=${removed ? "removed" : ""}>
        <td>
          ${[str(item.number), str(item.name)].filter((part) => part !== "").join(" ")}
          ${
            Array.isArray(item.aliases) && item.aliases.length > 0
              ? html`<div class="muted">Also called: ${item.aliases.map(str).join(", ")}</div>`
              : nothing
          }
        </td>
        <td>${kindName(item.type)}</td>
        <td class="number">${str(item.count)}</td>
        <td>${place.filter((part) => part !== "").join(" · ")}</td>
        <td class="date">${removed ? `Removed ${str(item.removed)}` : str(item.added)}</td>
        <td class="menu">
          <tk-menu
            .items=${this.menu(item, "contents", "content", () => void this.change("remove_content", { content_id: item.id }))}
            ?disabled=${this.busy}
          ></tk-menu>
          ${this.formDialog({
            key: `edit:${item.id}`,
            className: "edit",
            heading: `Edit ${str(item.name)}`,
            fields: CONTENT_FIELDS,
            values: item,
            save: (values) =>
              this.saveRecord("update_content", nulled(values, ["zone"]), ["content_id", item.id]),
          })}
        </td>
      </tr>
      ${this.historyRow("contents", item, 6)}`;
  }

  private renderProducts(data: Loaded): TemplateResult {
    const items = data.products;
    const empty = this.active(items).length === 0 && !this.removedProducts;
    return html`<section id="products">
      <div class="head">
        <ha-svg-icon .path=${mdiBottleTonicOutline}></ha-svg-icon>
        <h2 class="grow">Products</h2>
        ${empty ? nothing : this.addButton("add-product", "product")}
      </div>
      ${this.renderTopError()}
      ${
        empty
          ? html`<div class="empty">
              <ha-svg-icon .path=${mdiBottleTonicOutline}></ha-svg-icon>
              <p class="muted">No products yet.</p>
              ${this.addButton("add-product", "product")}
              ${this.showRemoved(this.removedProducts, (checked) => {
                this.removedProducts = checked;
              })}
            </div>`
          : html`<div class="tools">
                ${this.showRemoved(this.removedProducts, (checked) => {
                  this.removedProducts = checked;
                })}
              </div>
              <div class="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Purpose</th>
                      <th>Your dose</th>
                      <th>Label</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${repeat(
                      items,
                      (item) => item.id,
                      (item) => this.productRow(item),
                    )}
                  </tbody>
                </table>
              </div>`
      }
      ${this.formDialog({
        key: "add-product",
        className: "add",
        heading: "Add a product",
        fields: PRODUCT_FIELDS,
        submitLabel: "Add",
        submitIcon: PLUS,
        save: (values) => this.saveRecord("add_product", values),
      })}
    </section>`;
  }

  private productRow(item: Item): TemplateResult {
    const removed = typeof item.removed === "string";
    return html`<tr data-id=${item.id} class=${removed ? "removed" : ""}>
        <td>
          ${str(item.name)}
          ${removed ? html`<div class="muted">Removed ${str(item.removed)}</div>` : nothing}
        </td>
        <td>${str(item.purpose)}</td>
        <td>${str(item.your_dose)}</td>
        <td>${labelDose(item)}</td>
        <td class="menu">
          <tk-menu
            .items=${this.menu(item, "products", "product", () => void this.change("remove_product", { product_id: item.id }))}
            ?disabled=${this.busy}
          ></tk-menu>
          ${this.formDialog({
            key: `edit:${item.id}`,
            className: "edit",
            heading: `Edit ${str(item.name)}`,
            fields: PRODUCT_FIELDS,
            values: productValues(item),
            save: (values) => this.saveRecord("update_product", values, ["product_id", item.id]),
          })}
        </td>
      </tr>
      ${this.historyRow("products", item, 5)}`;
  }

  override render(): TemplateResult {
    const data = this.data;
    if (data === undefined) return html`${this.renderError()}`;
    if (this.narrow) {
      if (this.section === undefined) return this.renderLists(data);
      return html`${textButton({
        icon: BACK,
        label: "Tank",
        className: "back",
        onClick: () => {
          this.open(undefined);
        },
      })}
      ${this.renderSection(this.section, data)}`;
    }
    const shown = this.section ?? "contents";
    return html`<div class="layout">
      ${this.renderNav(data, shown)}
      <div>${this.renderSection(shown, data)}</div>
    </div>`;
  }

  /** The view's error, while no settings form shows it. */
  private renderTopError(): TemplateResult | typeof nothing {
    return this.editing === undefined ? this.renderError() : nothing;
  }
}

customElements.define("tk-tank", TkTank);
