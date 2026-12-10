import { mdiAirFilter, mdiFaucet, mdiNoteTextOutline, mdiWaves } from "@mdi/js";
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import type { TankkeeperApi } from "../api";
import { TkView, openGallery, shared } from "../base";
import { CAMERA, DOSE, TEST, icon, textButton } from "../buttons";
import { LABELS, type TestValue } from "../charts";
import { dayName, dayTitle, isoDate, pad, zoned } from "../format";
import { REASONS } from "../photo";
import { railStyles } from "../rail";
import type { Field, LogEntry, PhotoCheck, RecordRequest, Values } from "../types";

export const LOG_LIMIT = 100;
/** How many photo checks the timeline asks for. */
export const LOG_PHOTOS = 20;

type Kind = "all" | "dose" | "test" | "event" | "photo";
type View = "timeline" | "trends";

const KINDS: [Kind, string][] = [
  ["all", "All"],
  ["dose", "Doses"],
  ["test", "Tests"],
  ["event", "Events"],
  ["photo", "Photos"],
];
const VIEWS: [View, string][] = [
  ["timeline", "Timeline"],
  ["trends", "Trends"],
];

/** Each test reading: its name, its label in the form and the trends table (as on the charts), and its short label on the timeline. */
const TEST_VALUES: [TestValue, string, string][] = (
  [
    ["ammonia", "NH3"],
    ["nitrite", "NO2"],
    ["nitrate", "NO3"],
    ["phosphate", "PO4"],
    ["ph", "pH"],
    ["kh", "KH"],
    ["gh", "GH"],
    ["temperature_c", "°C"],
  ] as const
).map(([name, short]) => [name, LABELS[name], short]);

const TEST_FIELDS: Field[] = [
  { name: "source", label: "Water", type: "select", options: ["tank", "tap"] },
  ...TEST_VALUES.map(([name, label]): Field => ({ name, label, type: "number" })),
  { name: "notes", label: "Notes", type: "textarea" },
];

/** What the log says when a kind has nothing in it. */
const EMPTY: Record<Kind, string> = {
  all: "Nothing recorded yet. Record a dose or a test to start the log.",
  dose: "No doses recorded yet.",
  test: "No tests recorded yet.",
  event: "No events recorded yet.",
  photo: "No photos kept yet.",
};

/** One thing on the timeline: a log entry or a photo check. */
type Item = { time: string; entry: LogEntry } | { time: string; check: PhotoCheck };

function hhmm(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

function joined(...parts: (string | null | undefined)[]): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join(" · ");
}

/** What a log entry is called, how much it was, its icon and why it was done. */
function about(entry: LogEntry): { name: string; amount: string; path: string; detail: string } {
  if (entry.kind === "dose") {
    return {
      name: entry.product ?? "",
      amount: `${String(entry.amount_ml ?? 0)} ml`,
      path: DOSE,
      detail: joined(entry.why, entry.notes),
    };
  }
  if (entry.kind === "test") {
    const tap = entry.source === "tap";
    return {
      name: tap ? "Tap water test" : "Tank test",
      amount: "",
      path: tap ? mdiFaucet : TEST,
      detail: joined(entry.why, entry.notes),
    };
  }
  if (entry.kind === "filter") {
    return {
      name: entry.summary ?? `${entry.filter ?? "Filter"} check`,
      amount: "",
      path: mdiAirFilter,
      detail: joined(entry.notes),
    };
  }
  const percent = entry.water_change_percent;
  const litres = entry.water_litres;
  const tasks = entry.tasks ?? [];
  const water = typeof percent === "number";
  return {
    name:
      tasks.length > 0
        ? tasks.join(". ")
        : water
          ? "Water change"
          : typeof litres === "number"
            ? "Water"
            : "Event",
    amount: joined(
      water ? `${String(percent)}%` : undefined,
      typeof litres === "number" ? `${String(litres)} l` : undefined,
    ),
    path: water ? mdiWaves : mdiNoteTextOutline,
    detail: joined(entry.why, entry.notes),
  };
}

/** A test's readings, in the order of TEST_VALUES, as short label and value. */
function readings(entry: LogEntry): string[] {
  const values = entry.values ?? {};
  return TEST_VALUES.flatMap(([name, , short]) => {
    const value = values[name];
    return value === undefined ? [] : [`${short} ${String(value)}`];
  });
}

/** A dose task's text: a product name and an amount in ml, such as Bio-CO2 1.5 ml. */
const DOSE_TASK = /^(.+) ([0-9.]+) ml$/i;

/** The product and amount a dose task names, for the dose form to start with. Empty when the product is not one of the products. */
export function doseOf(text: string, products: readonly string[]): Values {
  const match = DOSE_TASK.exec(text.trim());
  if (match === null) return {};
  const [, name = "", amount = ""] = match;
  const product = products.find((product) => product.toLowerCase() === name.toLowerCase());
  const amountMl = Number(amount);
  return product === undefined || !Number.isFinite(amountMl)
    ? {}
    : { product, amount_ml: amountMl };
}

/**
 * The log and the camera's photos on a rail of days, newest first, filtered by kind.
 * Trends shows the same entries as tables: dose totals per product, test readings and events.
 */
export class TkLog extends TkView {
  static override properties = {
    ...TkView.properties,
    recordTask: { attribute: false },
    entries: { state: true },
    photos: { state: true },
    kind: { state: true },
    view: { state: true },
    products: { state: true },
  };

  static override styles = [
    shared,
    railStyles,
    css`
      section {
        container-type: inline-size;
      }
      .head {
        flex-wrap: wrap;
        gap: var(--tk-space-2, 8px);
      }
      /* On a narrow screen each toggle is one row of equal cells and the record buttons share a row, so neither wraps. */
      .toggle {
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        gap: 1px;
        margin-bottom: var(--tk-space-3, 12px);
        border: 1px solid var(--divider-color);
        border-radius: 12px;
        overflow: hidden;
        background: var(--divider-color);
      }
      .toggle button {
        min-height: 44px;
        padding: 0 4px;
        border: none;
        background: var(--card-background-color, #fff);
        color: var(--primary-text-color);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
        cursor: pointer;
      }
      .toggle button[aria-pressed="true"] {
        background: var(--tk-accent-tint, transparent);
        color: var(--tk-accent-text, var(--primary-color));
        font-weight: 600;
      }
      .toggle.views {
        flex: 1 1 100%;
        margin: 0;
      }
      /* The record buttons share a row while each keeps its label on one line, and stack on a smaller screen. */
      .actions.record {
        display: flex;
        flex-wrap: wrap;
      }
      .actions.record button {
        flex: 1 1 134px;
        justify-content: center;
        padding: 0 var(--tk-space-2, 8px);
      }
      @container (min-width: 600px) {
        .toggle {
          display: flex;
          flex-wrap: wrap;
          gap: var(--tk-space-2, 8px);
          border: none;
          border-radius: 0;
          overflow: visible;
          background: none;
        }
        .toggle button {
          min-height: 36px;
          padding: 0 var(--tk-space-3, 12px);
          border: 1px solid var(--divider-color);
          border-radius: 999px;
        }
        .toggle button[aria-pressed="true"] {
          border-color: var(--tk-accent, var(--primary-color));
        }
        .toggle.views {
          flex: none;
        }
        .actions.record button {
          flex: none;
          padding: 0 var(--tk-space-4, 16px);
        }
      }
      .item {
        grid-template-columns: 48px 36px minmax(0, 1fr);
      }
      .dot.event,
      .dot.photo {
        color: var(--secondary-text-color);
      }
      .dot.photo {
        overflow: hidden;
      }
      button.open-photo {
        all: unset;
        cursor: pointer;
        border-radius: 999px;
      }
      button.open-photo:focus-visible {
        outline: 2px solid var(--tk-accent, var(--primary-color));
      }
      .title .name {
        overflow-wrap: anywhere;
      }
      .amount {
        margin-left: var(--tk-space-2, 8px);
        color: var(--secondary-text-color);
        font-variant-numeric: tabular-nums;
      }
      .readings {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: 4px;
      }
      .review {
        margin-top: var(--tk-space-2, 8px);
        padding: var(--tk-space-1, 4px) 0 var(--tk-space-1, 4px) var(--tk-space-3, 12px);
        border-left: 3px solid var(--tk-accent, var(--primary-color));
      }
      .review-label {
        color: var(--tk-accent-text, var(--primary-color));
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
      }
      .review p {
        margin: var(--tk-space-1, 4px) 0 0;
        color: var(--secondary-text-color);
        white-space: pre-line;
      }
      .reading {
        padding: 0 var(--tk-space-2, 8px);
        border-radius: 6px;
        background: var(--secondary-background-color, transparent);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
        font-variant-numeric: tabular-nums;
      }
      .state.issue {
        color: var(--tk-act, var(--error-color));
        background: var(--tk-act-tint, transparent);
      }
      .empty {
        display: flex;
        align-items: center;
        gap: var(--tk-space-2, 8px);
      }
      .trends h3 {
        margin: var(--tk-space-4, 16px) 0 var(--tk-space-2, 8px);
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
        font-weight: 600;
      }
      .scroll {
        overflow-x: auto;
      }
      table {
        border-collapse: collapse;
        width: 100%;
        font-variant-numeric: tabular-nums;
      }
      th,
      td {
        padding: 6px var(--tk-space-2, 8px);
        border-bottom: 1px solid var(--divider-color);
        text-align: left;
        vertical-align: top;
      }
      thead th {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
        white-space: nowrap;
      }
      tbody th {
        font-weight: 500;
        white-space: nowrap;
      }
      td.number {
        text-align: right;
      }
      td.number,
      table.totals td,
      table.events td:first-child {
        white-space: nowrap;
      }
    `,
  ];

  declare entries: LogEntry[];
  declare photos: PhotoCheck[];
  declare kind: Kind;
  declare view: View;
  declare products: string[];
  /** The test or dose task the form completes, as when a reminder's Record or a task's Log opens the log. Each new request opens the form. */
  declare recordTask: RecordRequest | undefined;
  /** The product and amount of the dose task the form completes, which the dose form starts with. */
  private taskDose: Values = {};

  constructor() {
    super();
    this.recordTask = undefined;
    this.entries = [];
    this.photos = [];
    this.kind = "all";
    this.view = "timeline";
    this.products = [];
  }

  protected override reloadOn(): string[] {
    return ["api", "kind"];
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (
      changed.has("recordTask") &&
      this.recordTask !== undefined &&
      this.recordTask.form !== "care"
    )
      this.openDialog(this.recordTask.form);
    if (changed.has("dialog") && this.dialog === undefined) this.recordTask = undefined;
    if (changed.has("recordTask") || changed.has("products") || changed.has("dialog"))
      this.taskDose =
        this.recordTask?.form === "dose" ? doseOf(this.recordTask.text, this.products) : {};
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const kind = this.kind;
    const [log, photos, products] = await Promise.all([
      kind === "photo"
        ? { entries: [] }
        : api.call<{ entries: LogEntry[] }>("get_log", { kind, limit: LOG_LIMIT }),
      kind === "all" || kind === "photo"
        ? api.call<{ photos: PhotoCheck[] }>("list_photos", { limit: LOG_PHOTOS })
        : { photos: [] },
      api.call<{ products: { name: string }[] }>("list_products"),
    ]);
    return () => {
      this.entries = log.entries;
      this.photos = photos.photos;
      this.products = products.products.map((product) => product.name);
    };
  }

  private doseFields(): Field[] {
    return [
      { name: "product", label: "Product", type: "select", options: this.products, required: true },
      { name: "amount_ml", label: "Amount (ml)", type: "number", required: true },
      { name: "why", label: "Why", type: "text" },
      { name: "notes", label: "Notes", type: "textarea" },
    ];
  }

  private async record(tool: string, args: Values): Promise<boolean> {
    const saved = await this.run((api) => api.call(tool, args));
    if (saved) this.changed();
    return saved;
  }

  /** The task the open form completes: the request's task, when the form is the one it asked for. */
  private taskFor(form: "test" | "dose"): Values {
    return this.recordTask?.form === form ? { task_id: this.recordTask.taskId } : {};
  }

  private async recordTest(values: Values): Promise<boolean> {
    if (Object.keys(values).length === 0) return false;
    const { source, notes, ...readings } = values;
    const args: Values = { values: readings };
    if (source !== undefined) args.source = source;
    if (notes !== undefined) args.notes = notes;
    return this.record("record_test", { ...args, ...this.taskFor("test") });
  }

  /** The day and HH:MM of a time, in Home Assistant's time zone. */
  private when(time: string): { day: string; time: string } {
    const at = zoned(new Date(time), this.api?.timeZone);
    return { day: at.day, time: hhmm(at.minutes) };
  }

  private today(): string {
    return isoDate(new Date(), this.api?.timeZone);
  }

  /** A day and time in short words, for a table. */
  private stamp(time: string): string {
    const at = this.when(time);
    return `${dayName(at.day, this.today())} ${at.time}`;
  }

  private renderEntry(entry: LogEntry, time: string): TemplateResult {
    const { name, amount, path, detail } = about(entry);
    const values = entry.kind === "test" ? readings(entry) : [];
    return html`<li data-entry=${entry.id}>
      <div class="item">
        <span class="time">${time}</span>
        <span class="dot ${entry.kind}">${icon(path)}</span>
        <div class="body">
          <div class="title">
            <span class="name">${name}</span>${
              amount === "" ? nothing : html`<span class="amount">${amount}</span>`
            }
          </div>
          ${
            values.length === 0
              ? nothing
              : html`<div class="readings">
                  ${values.map((value) => html`<span class="reading">${value}</span>`)}
                </div>`
          }
          ${detail === "" ? nothing : html`<div class="detail">${detail}</div>`}
          ${
            entry.review
              ? html`<div class="review">
                  <span class="review-label">Claude's review</span>
                  <p>${entry.review}</p>
                </div>`
              : nothing
          }
        </div>
      </div>
    </li>`;
  }

  private renderPhoto(check: PhotoCheck, time: string): TemplateResult {
    return html`<li data-entry=${check.id}>
      <div class="item">
        <span class="time">${time}</span>
        <button
          class="open-photo"
          aria-label="Open the photos"
          @click=${() => {
            openGallery(this);
          }}
        >
          <span class="dot photo">
            ${
              check.photo_url === null
                ? icon(CAMERA)
                : html`<img src=${check.photo_url} alt="The tank at ${time}" />`
            }
          </span>
        </button>
        <div class="body">
          <div class="name">${REASONS[check.reason]} photo</div>
          ${
            check.summary === null || check.summary === ""
              ? nothing
              : html`<div class="detail">${check.summary}</div>`
          }
          ${check.issue ? html`<span class="state issue">Issue found</span>` : nothing}
        </div>
      </div>
    </li>`;
  }

  /**
   * The entries and photos newest first. A full list may stop before the other does,
   * so the timeline keeps only the time both lists cover.
   */
  private items(): Item[] {
    const oldest = (times: string[], limit: number): number =>
      times.length < limit ? -Infinity : Math.min(...times.map((time) => new Date(time).getTime()));
    const from = Math.max(
      oldest(
        this.entries.map((entry) => entry.time),
        LOG_LIMIT,
      ),
      oldest(
        this.photos.map((check) => check.time),
        LOG_PHOTOS,
      ),
    );
    return [
      ...this.entries.map((entry): Item => ({ time: entry.time, entry })),
      ...this.photos.map((check): Item => ({ time: check.time, check })),
    ]
      .filter((item) => new Date(item.time).getTime() >= from)
      .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
  }

  private renderRail(items: Item[]): TemplateResult {
    const today = this.today();
    const days = new Map<string, TemplateResult[]>();
    for (const item of items) {
      const at = this.when(item.time);
      const rows = days.get(at.day) ?? [];
      rows.push(
        "entry" in item
          ? this.renderEntry(item.entry, at.time)
          : this.renderPhoto(item.check, at.time),
      );
      days.set(at.day, rows);
    }
    return html`<ol class="rail">
      ${[...days].map(
        ([day, rows]) =>
          html`<li class="day${day === today ? " today" : ""}" data-day=${day}>
            <h3>${dayTitle(day, today)}</h3>
            <ul>
              ${rows}
            </ul>
          </li>`,
      )}
    </ol>`;
  }

  private renderTotals(doses: LogEntry[]): TemplateResult | typeof nothing {
    if (doses.length === 0) return nothing;
    const totals = new Map<string, { count: number; ml: number; last: string }>();
    for (const dose of doses) {
      const name = dose.product ?? "";
      const total = totals.get(name) ?? { count: 0, ml: 0, last: dose.time };
      total.count += 1;
      total.ml += dose.amount_ml ?? 0;
      if (new Date(dose.time) > new Date(total.last)) total.last = dose.time;
      totals.set(name, total);
    }
    const today = this.today();
    return html`<h3>Doses</h3>
      <div class="scroll">
        <table class="totals">
          <thead>
            <tr>
              <th>Product</th>
              <th>Doses</th>
              <th>Total</th>
              <th>Last</th>
            </tr>
          </thead>
          <tbody>
            ${[...totals]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(
                ([name, total]) =>
                  html`<tr>
                    <th>${name}</th>
                    <td class="number">${String(total.count)}</td>
                    <td class="number">${String(Math.round(total.ml * 100) / 100)} ml</td>
                    <td>${dayName(this.when(total.last).day, today)}</td>
                  </tr>`,
              )}
          </tbody>
        </table>
      </div>`;
  }

  private renderTests(tests: LogEntry[]): TemplateResult | typeof nothing {
    if (tests.length === 0) return nothing;
    const shown = TEST_VALUES.filter(([name]) =>
      tests.some((test) => test.values?.[name] !== undefined),
    );
    return html`<h3>Tests</h3>
      <div class="scroll">
        <table class="tests">
          <thead>
            <tr>
              <th>Reading</th>
              ${tests.map(
                (test) =>
                  html`<th>
                    ${joined(this.stamp(test.time), test.source === "tap" ? "Tap" : undefined)}
                  </th>`,
              )}
            </tr>
          </thead>
          <tbody>
            ${shown.map(
              ([name, label]) =>
                html`<tr>
                  <th>${label}</th>
                  ${tests.map((test) => {
                    const value = test.values?.[name];
                    return html`<td class="number">
                      ${value === undefined ? "–" : String(value)}
                    </td>`;
                  })}
                </tr>`,
            )}
          </tbody>
        </table>
      </div>`;
  }

  private renderEvents(events: LogEntry[]): TemplateResult | typeof nothing {
    if (events.length === 0) return nothing;
    return html`<h3>Events</h3>
      <div class="scroll">
        <table class="events">
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            ${events.map((event) => {
              const { name, amount, detail } = about(event);
              return html`<tr>
                <td>${this.stamp(event.time)}</td>
                <td>${joined(name, amount)}</td>
                <td>${detail}</td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>`;
  }

  private renderTrends(): TemplateResult {
    const of = (kind: string): LogEntry[] => this.entries.filter((entry) => entry.kind === kind);
    return html`<div class="trends">
      ${
        this.entries.length < LOG_LIMIT
          ? nothing
          : html`<p class="partial muted">From the latest ${LOG_LIMIT} entries</p>`
      }
      ${this.renderTotals(of("dose"))} ${this.renderTests(of("test"))}
      ${this.renderEvents(of("event"))}
    </div>`;
  }

  private renderToggle<T extends string>(
    className: string,
    label: string,
    options: [T, string][],
    current: T,
    pick: (value: T) => void,
  ): TemplateResult {
    return html`<div class="toggle ${className}" role="group" aria-label=${label}>
      ${options.map(
        ([value, text]) =>
          html`<button
            class=${value}
            aria-pressed=${value === current ? "true" : "false"}
            @click=${() => {
              pick(value);
            }}
          >
            ${text}
          </button>`,
      )}
    </div>`;
  }

  private renderBody(): TemplateResult {
    const items = this.items();
    const empty = this.view === "trends" ? this.entries.length === 0 : items.length === 0;
    if (empty) {
      return html`<p class="empty muted">${icon(mdiNoteTextOutline)} ${EMPTY[this.kind]}</p>`;
    }
    return this.view === "trends" ? this.renderTrends() : this.renderRail(items);
  }

  override render(): TemplateResult {
    const dose = this.taskDose;
    return html`
      <section>
        <div class="head">
          <h2 class="grow">Log</h2>
          ${this.renderToggle("views", "View", VIEWS, this.view, (view) => (this.view = view))}
        </div>
        <div class="actions record">
          ${textButton({
            icon: DOSE,
            label: "Record a dose",
            className: "dose",
            disabled: this.busy,
            onClick: () => {
              this.openDialog("dose");
            },
          })}
          ${textButton({
            icon: TEST,
            label: "Record a test",
            className: "test",
            disabled: this.busy,
            onClick: () => {
              this.openDialog("test");
            },
          })}
        </div>
        ${this.renderToggle("kinds", "Kind", KINDS, this.kind, (kind) => (this.kind = kind))}
        ${this.renderError()} ${this.renderBody()}
      </section>
      ${this.formDialog({
        key: "dose",
        className: "dose",
        heading: "Record a dose",
        fields: this.doseFields(),
        values: dose,
        submitLabel: "Record",
        submitIcon: DOSE,
        // The form sends only the fields changed from the dose it starts with.
        save: (values) =>
          this.record("record_dose", { ...dose, ...values, ...this.taskFor("dose") }),
      })}
      ${this.formDialog({
        key: "test",
        className: "test",
        heading: "Record a test result",
        fields: TEST_FIELDS,
        submitLabel: "Record",
        submitIcon: TEST,
        save: (values) => this.recordTest(values),
      })}
    `;
  }
}

customElements.define("tk-log", TkLog);
