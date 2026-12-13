import { mdiAirFilter, mdiCheckboxMarkedCircleOutline } from "@mdi/js";
import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import type { TankkeeperApi } from "../api";
import { SUITCASE, awayAhead, awayHeadline, awayOn, awayRange, awayStyles } from "../away";
import { TkView, openChat, openPage, openRecord, shared, type ActionPlace } from "../base";
import { CHAT, CHECK, CLOSE, DOSE, PLUS, TEST, icon, iconButton, textButton } from "../buttons";
import {
  cycleLanes,
  latestTest,
  parameterCharts,
  renderChart,
  renderSpark,
  trendTiles,
  type LatestReading,
  type TrendTile,
} from "../charts";
import { renderCheckInPanel, renderWhyPanel, statusCardStyles } from "../status-card";
import {
  careLabel,
  careTaskFilter,
  daysLeft,
  dueChip,
  dueWhen,
  filterForTask,
  nextJob,
  used,
} from "../filters";
import { addDays, changeText, dayName, isoDate, shortTime, sourceText } from "../format";
import "../tk-history";
import { kindOf } from "../tk-week";
import "./camera";
import "./feeding";
import type {
  Away,
  AwayList,
  CareItem,
  FilterInfo,
  Level,
  PhotoCheck,
  LogEntry,
  Plan,
  Proposal,
  RecordRequest,
  Status,
  Task,
  TankFilter,
  TankInfo,
  Values,
} from "../types";

export const WEEK_DAYS = 7;
export const CHART_DAYS = 60;

/** The icon of each kind of task. */
const TASK_ICONS: Record<ReturnType<typeof kindOf>, string> = {
  test: TEST,
  dose: DOSE,
  task: mdiCheckboxMarkedCircleOutline,
};
/** A tile's level in a word. */
const TILE_WORDS: Record<Level, string> = { on_course: "OK", watch: "Watch", act: "Act" };

/** The tank at a glance: status, tasks, charts and what is waiting for the Member. */
export class TkOverview extends TkView {
  static override properties = {
    ...TkView.properties,
    status: { state: true },
    tank: { state: true },
    plan: { state: true },
    log: { state: true },
    filters: { state: true },
    proposals: { state: true },
    result: { state: true },
    allChecks: { state: true },
    recordTask: { attribute: false },
  };

  static override styles = [
    shared,
    statusCardStyles,
    awayStyles,
    css`
      .away-card {
        display: grid;
        gap: var(--tk-space-3, 12px);
        padding: var(--tk-space-4, 16px);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-card, 12px);
      }
      .away-card .top {
        display: flex;
        gap: var(--tk-space-3, 12px);
        align-items: center;
      }
      .away-card h2 {
        margin: 0;
        font: var(--tk-type-body, 400 16px / 1.5 sans-serif);
        font-weight: 600;
      }
      :host {
        container-type: inline-size;
      }
      .now,
      .pair {
        display: flex;
        flex-wrap: wrap;
        gap: var(--tk-space-5);
        align-items: stretch;
        margin-bottom: var(--tk-space-6);
      }
      .now > section,
      .pair > section {
        min-width: 0;
        margin: 0;
      }
      .now #today {
        flex: 7 1 340px;
      }
      .now #waiting {
        flex: 5 1 260px;
      }
      .pair #filters {
        flex: 7 1 520px;
      }
      .pair #week {
        flex: 5 1 340px;
      }
      .sec-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--tk-space-2);
        margin-bottom: var(--tk-space-3);
      }
      .sec-head h2 {
        margin: 0;
      }
      .ico {
        width: 40px;
        height: 40px;
        border-radius: 999px;
        flex: none;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--tk-accent-tint);
        color: var(--tk-accent-text);
      }
      .ico svg {
        width: 20px;
        height: 20px;
      }
      li.task .row {
        flex-wrap: nowrap;
        align-items: center;
        gap: var(--tk-space-3);
      }
      li.task .row > .muted {
        flex: none;
      }
      li.task .actions {
        display: flex;
        flex: none;
        flex-wrap: nowrap;
        gap: var(--tk-space-2);
      }
      li.task button {
        min-height: 36px;
        padding: 0 var(--tk-space-3);
        font: var(--tk-type-label);
      }
      li.filter-task.open {
        display: grid;
        gap: var(--tk-space-3);
        padding: var(--tk-space-3);
        border-radius: var(--tk-radius-control);
        background: var(--tk-accent-tint);
      }
      li.filter-task .actions button {
        min-height: 44px;
      }
      li.filter-task .actions button.record-care {
        flex: 1;
        justify-content: center;
      }
      #filters button.record-care {
        width: 100%;
        min-height: 44px;
        justify-content: center;
        margin-top: var(--tk-space-4);
      }
      li.task button.skip {
        color: var(--secondary-text-color);
      }
      li.task button.complete {
        border-color: transparent;
        background: var(--tk-accent-tint);
        color: var(--tk-accent-text);
      }
      section.plain {
        background: none;
        border: none;
        padding: 0;
        margin-bottom: var(--tk-space-6);
      }
      .tiles {
        display: grid;
        grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
        gap: var(--tk-space-4);
      }
      @container (max-width: 900px) {
        .tiles {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
      }
      @container (max-width: 560px) {
        .tiles {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      .tile {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: var(--tk-space-2);
        margin: 0;
        padding: var(--tk-space-4);
      }
      .tile-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--tk-space-2);
      }
      .tile .name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font: var(--tk-type-label);
      }
      .tile .value strong {
        font: var(--tk-type-display);
      }
      .pill {
        display: inline-flex;
        align-items: center;
        height: 24px;
        padding: 0 var(--tk-space-2);
        border-radius: 999px;
        font: var(--tk-type-meta);
        font-weight: 500;
        white-space: nowrap;
        background: var(--secondary-background-color);
        color: var(--secondary-text-color);
      }
      .pill.on_course {
        background: var(--tk-ok-tint);
        color: var(--tk-ok);
      }
      .pill.watch {
        background: var(--tk-watch-tint);
        color: var(--tk-watch);
      }
      .pill.act {
        background: var(--tk-act-tint);
        color: var(--tk-act);
      }
      #latest-test .readings {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
        gap: var(--tk-space-3);
      }
      .reading {
        display: flex;
        flex-direction: column;
        gap: var(--tk-space-1);
        padding: var(--tk-space-3);
        border-radius: 8px;
        background: var(--secondary-background-color);
        font-variant-numeric: tabular-nums;
      }
      .reading .name {
        font: var(--tk-type-label);
        color: var(--secondary-text-color);
      }
      .reading.watch {
        background: var(--tk-watch-tint);
      }
      .reading.watch .name {
        color: var(--tk-watch);
      }
      .reading.act {
        background: var(--tk-act-tint);
      }
      .reading.act .name {
        color: var(--tk-act);
      }
      .meaning {
        margin-top: var(--tk-space-4);
        padding: var(--tk-space-4);
        border-radius: 8px;
        background: var(--tk-accent-tint);
      }
      .meaning-label {
        font: var(--tk-type-label);
        color: var(--tk-accent-text);
      }
      .meaning p {
        margin: var(--tk-space-2) 0 0;
        white-space: pre-line;
      }
      svg.spark {
        width: 100%;
        height: 44px;
        overflow: visible;
        stroke: var(--tk-accent);
        stroke-width: 2;
        fill: var(--tk-accent);
      }
      svg.spark polyline {
        fill: none;
        vector-effect: non-scaling-stroke;
      }
      svg.spark .dot {
        stroke-width: 6;
        stroke-linecap: round;
        vector-effect: non-scaling-stroke;
      }
      a.all {
        color: var(--tk-accent-text);
        font: var(--tk-type-label);
        text-decoration: none;
      }
      #filters .filter {
        display: grid;
        gap: var(--tk-space-4);
      }
      #filters .filter + .filter {
        margin-top: var(--tk-space-5);
      }
      #filters .top {
        display: flex;
        flex-wrap: wrap;
        gap: var(--tk-space-4) var(--tk-space-5);
        align-items: center;
      }
      #filters .lead {
        display: flex;
        flex: 1 1 260px;
        gap: var(--tk-space-4);
        align-items: center;
      }
      #filters .next {
        display: grid;
        gap: var(--tk-space-1);
      }
      #filters .next strong {
        font: var(--tk-type-title);
      }
      #filters .chip {
        display: inline-block;
        padding: 2px var(--tk-space-3);
        border-radius: 999px;
        font: var(--tk-type-label);
        color: var(--tk-ok);
        background: var(--tk-ok-tint);
      }
      #filters .chip.due {
        color: var(--tk-watch);
        background: var(--tk-watch-tint);
      }
      #filters .chip.late {
        color: var(--tk-act);
        background: var(--tk-act-tint);
      }
      #filters .chip.held {
        color: var(--secondary-text-color);
        background: var(--secondary-background-color);
      }
      .due-date {
        display: grid;
        flex: none;
        width: 72px;
        overflow: hidden;
        text-align: center;
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 12px);
      }
      .due-date .weekday {
        padding: 3px 0;
        font: var(--tk-type-meta);
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--secondary-text-color);
        background: var(--secondary-background-color);
      }
      .due-date.due .weekday {
        color: #fff;
        background: var(--tk-watch);
      }
      .due-date.late .weekday {
        color: #fff;
        background: var(--tk-act);
      }
      .due-date .day {
        padding-top: var(--tk-space-1);
        font: var(--tk-type-title);
      }
      .due-date .month {
        padding-bottom: var(--tk-space-2);
        font: var(--tk-type-meta);
        color: var(--secondary-text-color);
      }
      #filters .summary {
        display: grid;
        flex: 1 1 280px;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--tk-space-2);
        margin: 0;
      }
      #filters .summary div {
        display: grid;
        gap: 2px;
        padding: var(--tk-space-2) var(--tk-space-3);
        border-radius: var(--tk-radius-control);
        background: var(--secondary-background-color);
      }
      #filters .summary dt {
        font: var(--tk-type-meta);
        color: var(--secondary-text-color);
      }
      #filters .summary dd {
        margin: 0;
        font: var(--tk-type-label);
      }
      #filters .jobs {
        display: grid;
        gap: var(--tk-space-3);
        margin: 0;
        padding: var(--tk-space-4) 0 0;
        border-top: 1px solid var(--divider-color);
        list-style: none;
      }
      #filters .jobs li {
        display: grid;
        grid-template-columns: minmax(4rem, 1fr) auto;
        gap: var(--tk-space-2) var(--tk-space-3);
        align-items: center;
        font: var(--tk-type-body);
      }
      #filters .jobs li > span:first-child {
        grid-column: 1 / -1;
      }
      #filters .jobs .muted {
        font: var(--tk-type-meta);
        text-align: right;
        white-space: nowrap;
      }
      #filters .bar {
        height: 6px;
        border-radius: 3px;
        background: var(--divider-color);
        overflow: hidden;
      }
      #filters .bar span {
        display: block;
        height: 100%;
        border-radius: 3px;
        background: var(--tk-ok);
      }
      #filters .bar.due span {
        background: var(--tk-watch);
      }
      #filters .bar.late span {
        background: var(--tk-act);
      }
      #filters .bar.held {
        box-sizing: border-box;
        background: none;
        border: 1px dashed var(--secondary-text-color);
      }
      #week .days {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      #week .days > li {
        display: grid;
        gap: var(--tk-space-2);
        padding: var(--tk-space-3) 0;
      }
      #week .when {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: var(--tk-space-2);
      }
      #week .date {
        font: var(--tk-type-label);
        font-weight: 600;
      }
      #week .items {
        display: grid;
        gap: var(--tk-space-3);
      }
      #week .items li {
        display: flex;
        align-items: flex-start;
        gap: var(--tk-space-3);
        padding: 0;
        border: none;
      }
      #week .task {
        display: grid;
        min-width: 0;
      }
      #week .time {
        font: var(--tk-type-meta);
        font-variant-numeric: tabular-nums;
      }
      .ico.small {
        width: 28px;
        height: 28px;
      }
      .ico.small svg {
        width: 16px;
        height: 16px;
      }
      .lanes,
      #parameters .charts {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--tk-space-5);
      }
      @container (max-width: 860px) {
        .lanes,
        #parameters .charts {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      @container (max-width: 560px) {
        .lanes,
        #parameters .charts {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      .lane-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--tk-space-2);
      }
      .lane h3 {
        margin: 0 0 var(--tk-space-2);
      }
    `,
  ];

  declare status: Status | undefined;
  declare tank: TankInfo | undefined;
  declare plan: Plan | undefined;
  declare log: LogEntry[];
  declare filters: FilterInfo | undefined;
  declare proposals: Proposal[];
  declare away: Away[];
  /** The check Analyse tank now last ran, from the toolbar. */
  declare result: PhotoCheck | undefined;
  /** Whether the Why panel lists every check, not only the problems or the first few. */
  declare allChecks: boolean;
  /** The filter care task a reminder's Record link names: its filter's care form opens once the filters load. */
  declare recordTask: RecordRequest | undefined;
  private recordFilter: string | undefined;

  constructor() {
    super();
    this.status = undefined;
    this.tank = undefined;
    this.plan = undefined;
    this.log = [];
    this.filters = undefined;
    this.proposals = [];
    this.away = [];
    this.result = undefined;
    this.allChecks = false;
    this.recordTask = undefined;
    this.recordFilter = undefined;
  }

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (changed.has("recordTask") && this.recordTask?.form === "care") {
      this.recordFilter = careTaskFilter(this.recordTask.taskId);
    }
    const filters = this.filters?.filters;
    if (this.recordFilter === undefined || filters === undefined) return;
    const id = this.recordFilter;
    this.recordFilter = undefined;
    if (filters.some((filter) => filter.id === id && filter.removed === null))
      this.openDialog(`care:${id}`);
  }

  /** A check from the toolbar can change the records, so the view loads again. */
  protected override reloadOn(): string[] {
    return ["api", "result"];
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const today = isoDate(new Date(), api.timeZone);
    const [status, tank, plan, log, filters, proposals, away] = await Promise.all([
      api.call<Status>("get_status"),
      api.call<TankInfo>("get_tank"),
      api.call<Plan>("get_plan", { start: today, end: addDays(today, WEEK_DAYS) }),
      api.call<{ entries: LogEntry[] }>("get_log", {
        kind: "test",
        since: addDays(today, -CHART_DAYS),
        limit: 500,
      }),
      api.call<FilterInfo>("get_filter"),
      api.call<{ proposals: Proposal[] }>("list_proposals", { state: "pending" }),
      api.call<AwayList>("list_away"),
    ]);
    return () => {
      this.status = status;
      this.tank = tank;
      this.plan = plan;
      this.log = log.entries;
      this.filters = filters;
      this.proposals = proposals.proposals;
      this.away = away.away;
    };
  }

  private async act(
    action: (api: TankkeeperApi) => Promise<unknown>,
    place?: ActionPlace,
  ): Promise<void> {
    if (await this.run(action, place)) this.changed();
  }

  /** The next away period, while away or in the week before it starts. */
  private renderAway(today: string): TemplateResult | typeof nothing {
    const period = awayAhead(this.away, today).find(
      (item) => item.start <= addDays(today, WEEK_DAYS),
    );
    if (period === undefined) return nothing;
    const away = today >= period.start;
    return html`<section class="away-card" data-away=${period.id}>
      <div class="top">
        <span class="away-icon">${icon(SUITCASE)}</span>
        <div>
          <h2>${awayHeadline(period, today)}</h2>
          <span class="muted"
            >${away ? `Back ${dayName(period.first_back, today)}` : awayRange(period, today)}</span
          >
        </div>
      </div>
      <div class="chips">
        <span class="chip">No reminders</span>
        <span class="chip">Feeding off</span>
        <span class="chip">Report at 20:05</span>
      </div>
    </section>`;
  }

  /** The status card, first on the page: what the newest water test changed, and why the tank has its status. */
  private renderStatus(status: Status): TemplateResult {
    return html`<section
      id="status"
      class=${status.status === null ? "status" : `status ${status.status}`}
    >
      <div class="panels">
        ${status.check_in === null ? nothing : renderCheckInPanel(status.check_in, status.rules)}
        ${renderWhyPanel(status.status, status.rules, this.allChecks, () => {
          this.allChecks = !this.allChecks;
        })}
      </div>
    </section>`;
  }

  private scrollToCamera(event: Event): void {
    event.preventDefault();
    this.renderRoot.querySelector("tk-camera")?.scrollIntoView({ block: "start" });
  }

  /** What the check Analyse tank now last ran found. */
  private renderResult(): TemplateResult | typeof nothing {
    const result = this.result;
    if (result === undefined) return nothing;
    return html`<section id="result">
      <div class="muted">${shortTime(result.time)}</div>
      ${result.asked ? html`<strong>${result.issue ? "Issue found" : "No issue found"}</strong>` : nothing}
      ${result.summary === null ? nothing : html`<div>${result.summary}</div>`}
      ${result.suggestion === null ? nothing : html`<div>Suggested: ${result.suggestion}</div>`}
      ${result.note === null ? nothing : html`<div class="muted">${result.note}</div>`}
      <a
        class="camera-link"
        href="#camera"
        @click=${(event: Event) => {
          this.scrollToCamera(event);
        }}
        >See it in the Camera section</a
      >
    </section>`;
  }

  /** The filter a task of today is about, when it is a plain task that names one. */
  private taskFilter(task: Task): TankFilter | undefined {
    if (kindOf(task) !== "task") return undefined;
    const filters = this.filters?.filters ?? [];
    const care = careTaskFilter(task.id);
    if (care !== undefined)
      return filters.find((filter) => filter.id === care && filter.removed === null);
    return filterForTask(task.text, filters);
  }

  /**
   * Record filter care, then complete the tasks it was for. Recording completes filter care tasks itself. The form closes once the care is
   * recorded, so a task that fails to complete leaves its error on the view, not a Save that would
   * record the care twice.
   */
  private async recordCare(args: Values, tasks: readonly Task[]): Promise<boolean> {
    const care = { recorded: false };
    const done = await this.run(async (api) => {
      await api.call("record_filter_check", args);
      care.recorded = true;
      for (const task of tasks) {
        if (careTaskFilter(task.id) === undefined)
          await api.call("complete_task", { task_id: task.id });
      }
    });
    if (!care.recorded) return false;
    if (!done) {
      // Show the care and the tasks that did complete, with Save off, and keep the task's error.
      const error = this.error;
      this.busy = true;
      try {
        await this.reload();
      } finally {
        this.busy = false;
      }
      this.error = error;
    }
    this.changed();
    return true;
  }

  /** The open filter tasks of today for a filter. */
  private filterTasks(filter: TankFilter, todays: readonly Task[]): Task[] {
    return todays.filter(
      (task) => task.state === "open" && this.taskFilter(task)?.id === filter.id,
    );
  }

  /**
   * The Log button of a test or dose task. A dose task that names its product and amount completes, which logs that
   * dose. Any other opens the Log's form for the task, and saving it completes the task.
   */
  private logButton(task: Task, form: "test" | "dose"): TemplateResult {
    return html`<button
      class="complete log"
      ?disabled=${this.busy}
      @click=${() => {
        if (form === "dose" && task.dose !== null) {
          void this.act((api) => api.call("complete_task", { task_id: task.id }));
          return;
        }
        // A new request on each click, so the Log page opens the form again.
        openRecord(this, { form, taskId: task.id });
      }}
    >
      Log
    </button>`;
  }

  /** The buttons of an open task: Skip, and Done, Log on a test or dose task, or Record what you did on a filter task. */
  private taskActions(task: Task, filter: TankFilter | undefined): TemplateResult {
    const skip = html`<button
      class="skip"
      ?disabled=${this.busy}
      @click=${() => void this.act((api) => api.call("skip_task", { task_id: task.id }))}
    >
      Skip
    </button>`;
    const kind = kindOf(task);
    if (filter === undefined && kind !== "task") {
      return html`<div class="actions">${skip} ${this.logButton(task, kind)}</div>`;
    }
    if (filter === undefined) {
      return html`<div class="actions">
        ${skip}
        <button
          class="complete"
          ?disabled=${this.busy}
          @click=${() => void this.act((api) => api.call("complete_task", { task_id: task.id }))}
        >
          Done
        </button>
      </div>`;
    }
    const key = `care:task:${task.id}`;
    return html`<div class="actions">
        ${skip}
        ${textButton({
          icon: PLUS,
          label: "Record what you did",
          className: "record-care",
          primary: true,
          disabled: this.busy,
          onClick: () => {
            this.openDialog(key);
          },
        })}
      </div>
      ${this.careDialog({
        key,
        filter,
        tasks: [task.text],
        save: (args) => this.recordCare(args, [task]),
      })}`;
  }

  /** A task of today. A filter task has the filter icon, and its actions on a row of their own. */
  private renderTask(task: Task, buttons: boolean): TemplateResult {
    const filter = this.taskFilter(task);
    const open = buttons && task.state === "open";
    const meta =
      filter === undefined
        ? task.time
        : [task.time, "Filter care"].filter((part) => part !== null).join(" · ");
    const actions = open ? this.taskActions(task, filter) : nothing;
    return html`<li
      class="task ${filter === undefined ? "" : "filter-task"} ${open ? "open" : ""}"
      data-filter=${ifDefined(filter?.id)}
    >
      <div class="row">
        <span class="ico"
          >${icon(filter === undefined ? TASK_ICONS[kindOf(task)] : mdiAirFilter)}</span
        >
        <span class="grow">
          <div>${task.text}</div>
          ${meta === null ? nothing : html`<div class="muted">${meta}</div>`}
        </span>
        ${open ? nothing : html`<span class="muted">${task.state === "open" ? "" : task.state}</span>`}
        ${filter === undefined ? actions : nothing}
      </div>
      ${filter === undefined ? nothing : actions}
    </li>`;
  }

  private scrollToCharts(event: Event): void {
    event.preventDefault();
    this.renderRoot.querySelector("#parameters")?.scrollIntoView({ block: "start" });
  }

  private renderTile(tile: TrendTile): TemplateResult {
    const tests = `${String(tile.tests)} ${tile.tests === 1 ? "test" : "tests"}`;
    return html`<div class="tile card" data-parameter=${tile.key}>
      <div class="tile-head">
        <span class="name">${tile.name}</span>
        ${
          tile.level === null
            ? nothing
            : html`<span class="pill ${tile.level}">${TILE_WORDS[tile.level]}</span>`
        }
      </div>
      <div class="value">
        <strong>${String(tile.value)}</strong
        >${tile.unit === "" ? nothing : html` <span class="muted">${tile.unit}</span>`}
      </div>
      ${renderSpark(tile)}
      <div class="muted sub">${tile.limit === null ? tests : `${tile.limit} · ${tests}`}</div>
    </div>`;
  }

  /** The newest test: each reading against the test before it, and Claude's write-up of what it means. */
  private renderLatestTest(status: Status): TemplateResult | typeof nothing {
    const latest = latestTest(this.log, status.rules);
    if (latest === null) return nothing;
    const { entry, readings } = latest;
    return html`<section id="latest-test">
      <div class="sec-head">
        <h2>Latest test</h2>
        <span class="muted"
          >${entry.source === "tap" ? "Tap test" : "Tank test"} · ${shortTime(entry.time)} ·
          <a
            class="all"
            href="#log"
            @click=${(event: Event) => {
              event.preventDefault();
              openPage(this, "log");
            }}
            >Open in log</a
          ></span
        >
      </div>
      <div class="readings">${readings.map((reading) => renderReading(reading))}</div>
      ${
        entry.review
          ? html`<div class="meaning">
              <span class="meaning-label">What it means · Claude</span>
              <p>${entry.review}</p>
            </div>`
          : nothing
      }
    </section>`;
  }

  private renderTrends(status: Status): TemplateResult {
    const tiles = trendTiles(this.log, status.rules, status.settings);
    return html`<section id="trends" class="plain">
      <div class="sec-head">
        <h2>Trends</h2>
        <a
          class="all"
          href="#parameters"
          @click=${(event: Event) => {
            this.scrollToCharts(event);
          }}
          >All charts</a
        >
      </div>
      ${
        tiles.length === 0
          ? html`<p class="muted empty">No tests yet</p>`
          : html`<div class="tiles" style="--cols: ${String(tileColumns(tiles.length))}">
              ${tiles.map((tile) => this.renderTile(tile))}
            </div>`
      }
    </section>`;
  }

  /**
   * Each filter: a date tile for the next job with a summary beside it, then a bar for each other job, held ones last.
   * The bars are the time used since the job was last done.
   */
  private renderFilters(todays: Task[]): TemplateResult | typeof nothing {
    const info = this.filters;
    if (info === undefined || info.filters.length === 0) return nothing;
    return html`<section id="filters">
      <div class="sec-head"><h2>Filter</h2></div>
      ${info.filters.map((filter) => {
        const next = nextJob(filter);
        if (next === undefined) {
          return html`<p class="muted" data-filter=${filter.id}>${filter.name}: no care set</p>`;
        }
        const rest = filter.care.filter((item) => item !== next);
        const rows = [
          ...rest.filter((item) => item.due !== "held"),
          ...rest.filter((item) => item.due === "held"),
        ];
        return html`<div class="filter" data-filter=${filter.id}>
          <div class="top">
            <div class="lead">
              ${dueDate(next, info.today)}
              <div class="next">
                <span class="muted">${filter.name}</span>
                <strong>${careLabel(next)}</strong>
                <span><span class="chip ${next.due}">${dueChip(next)}</span></span>
              </div>
            </div>
            <dl class="summary">
              ${summary(filter, rows, info.today).map(
                ([term, value]) =>
                  html`<div>
                    <dt>${term}</dt>
                    <dd>${value}</dd>
                  </div>`,
              )}
            </dl>
          </div>
          ${this.careButton(filter, todays)}
          ${
            rows.length === 0
              ? nothing
              : html`<ul class="jobs">
                  ${rows.map(
                    (item) =>
                      html`<li data-care="${item.care}:${item.media_id ?? ""}">
                        <span>${careLabel(item)}</span>
                        <span class="bar ${item.due}"
                          >${
                            item.due === "held"
                              ? nothing
                              : html`<span
                                  style="width: ${String(Math.round(used(item) * 100))}%"
                                ></span>`
                          }</span
                        >
                        <span class="muted">${dueWhen(item, info.today)}</span>
                      </li>`,
                  )}
                </ul>`
          }
        </div>`;
      })}
    </section>`;
  }

  /** The Filter card's button for care done with or without a task. Saving completes today's open tasks for the filter. */
  private careButton(filter: TankFilter, todays: readonly Task[]): TemplateResult {
    const tasks = this.filterTasks(filter, todays);
    const key = `care:${filter.id}`;
    return html`${textButton({
      icon: PLUS,
      label: "Record filter care",
      className: "record-care",
      primary: true,
      disabled: this.busy,
      onClick: () => {
        this.openDialog(key);
      },
    })}
    ${this.careDialog({
      key,
      filter,
      tasks: tasks.map((task) => task.text),
      save: (args) => this.recordCare(args, tasks),
    })}`;
  }

  /** Ammonia, nitrite and nitrate, a lane each on its own scale, over one time span. */
  private renderCycle(status: Status): TemplateResult {
    const { lanes, span } = cycleLanes(this.log, status.settings);
    return html`<section id="cycle">
      <h2>Cycle</h2>
      ${
        span === null
          ? html`<p class="muted">No readings yet</p>`
          : html`<div class="lanes">
              ${lanes.map(
                (lane) =>
                  html`<div class="lane" data-parameter=${lane.key}>
                    <div class="lane-head">
                      <h3>${lane.label}</h3>
                      ${lane.limit === null ? nothing : html`<span class="muted limit">${lane.limit}</span>`}
                    </div>
                    ${renderChart(lane.chart, lane.label, span)}
                  </div>`,
              )}
            </div>`
      }
    </section>`;
  }

  /** The tasks after today, by day under a header, each with an icon for its kind and its time below the text. */
  private renderWeek(week: Task[], today: string): TemplateResult {
    const days = [...new Set(week.map((task) => task.date))];
    return html`<section id="week">
      <h2>Next 7 days</h2>
      ${week.length === 0 ? html`<p class="muted">No tasks</p>` : nothing}
      <ol class="days">
        ${days.map(
          (day) =>
            html`<li class="day">
              ${this.renderDay(
                day,
                week.filter((task) => task.date === day),
                today,
              )}
            </li>`,
        )}
      </ol>
    </section>`;
  }

  private renderDay(day: string, tasks: Task[], today: string): TemplateResult {
    return html`<div class="when">
        <span class="date">${dayName(day, today)}</span>
        <span class="muted count">${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}</span>
      </div>
      <ul class="items">
        ${tasks.map(
          (task) =>
            html`<li>
              <span class="ico small">${icon(TASK_ICONS[kindOf(task)])}</span>
              <span class="task"
                ><span>${task.text}</span>
                ${task.time === null ? nothing : html`<span class="muted time">${task.time}</span>`}</span
              >
            </li>`,
        )}
      </ul>`;
  }

  private renderParameters(status: Status, tank: TankInfo): TemplateResult {
    const { charts, empty } = parameterCharts(
      this.log,
      status.settings,
      tank.tank.temperature_c,
      tank.water,
    );
    return html`<section id="parameters">
      <h2>Water parameters</h2>
      <div class="charts">
        ${charts.map(
          (item) =>
            html`<div class="parameter" data-parameter=${item.key}>
              <h3>${item.label}</h3>
              ${renderChart(item.chart, item.label)}
            </div>`,
        )}
      </div>
      ${empty.length === 0 ? nothing : html`<p class="muted">No readings yet for: ${empty.join(", ")}</p>`}
    </section>`;
  }

  private renderProposal(proposal: Proposal): TemplateResult {
    return html`<li>
      <strong class="pre">${proposal.summary}</strong>
      <div class="pre">${proposal.reason}</div>
      <div class="muted">${sourceText(proposal.source)} · ${shortTime(proposal.created)}</div>
      ${proposal.changes.map((change) => html`<div class="muted">${changeText(change)}</div>`)}
      ${this.renderActionError(proposal.proposal_id)}
      <div class="actions">
        ${iconButton({
          icon: CHAT,
          label: "Discuss",
          className: "discuss",
          onClick: () => {
            openChat(this, { kind: "proposal", id: proposal.proposal_id });
          },
        })}
        ${iconButton({
          icon: CLOSE,
          label: "Reject",
          className: "reject",
          disabled: this.busy,
          onClick: () =>
            void this.act((api) => api.reject(proposal.proposal_id), {
              key: proposal.proposal_id,
              heading: "Couldn't reject this",
            }),
        })}
        ${iconButton({
          icon: CHECK,
          label: "Accept",
          className: "accept",
          disabled: this.busy,
          onClick: () =>
            void this.act((api) => api.accept(proposal.proposal_id), {
              key: proposal.proposal_id,
              heading: "Couldn't accept this",
            }),
        })}
      </div>
    </li>`;
  }

  override render(): TemplateResult {
    const { status, tank, plan } = this;
    if (status === undefined || tank === undefined || plan === undefined) {
      return this.error
        ? html`<p class="error">${this.error}</p>`
        : html`<p class="muted">Loading</p>`;
    }
    const today = isoDate(new Date(), this.api?.timeZone);
    const todays = plan.tasks.filter((task) => task.date === today);
    const week = plan.tasks.filter((task) => task.date > today);
    return html`
      ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
      ${this.renderStatus(status)} ${this.renderAway(today)} ${this.renderResult()}
      <div class="now">
        <section id="today">
          <div class="sec-head">
            <h2>Tasks today</h2>
            <span class="muted count"
              >${todays.length} ${todays.length === 1 ? "task" : "tasks"}</span
            >
          </div>
          ${
            todays.length === 0
              ? html`<p class="muted">
                  ${awayOn(this.away, today) === undefined ? "No tasks today" : "No tasks while you are away"}
                </p>`
              : nothing
          }
          <ul>
            ${repeat(
              todays,
              (task) => task.id,
              (task) => this.renderTask(task, true),
            )}
          </ul>
        </section>
        <section id="waiting">
          <div class="sec-head">
            <h2>Waiting for you</h2>
            ${this.proposals.length === 0 ? nothing : html`<span class="muted count">${this.proposals.length}</span>`}
          </div>
          ${this.proposals.length === 0 ? html`<p class="muted">Nothing is waiting for you</p>` : nothing}
          <ul>
            ${repeat(
              this.proposals,
              (proposal) => proposal.proposal_id,
              (proposal) => this.renderProposal(proposal),
            )}
          </ul>
        </section>
      </div>
      ${this.renderLatestTest(status)} ${this.renderTrends(status)}
      <div class="pair">${this.renderFilters(todays)} ${this.renderWeek(week, today)}</div>
      <tk-feeding .api=${this.api} .stamp=${this.version}></tk-feeding>
      ${this.renderCycle(status)} ${this.renderParameters(status, tank)}
      <tk-camera .api=${this.api} .stamp=${this.version}></tk-camera>
    `;
  }
}

customElements.define("tk-overview", TkOverview);

/** The facts beside a filter's next job: the jobs due this week, the next service, the media and the flow. */
function summary(filter: TankFilter, rows: CareItem[], today: string): [string, string][] {
  const week = rows.filter((item) => item.due !== "held" && daysLeft(item) <= 7);
  const first = week[0];
  const lines: [string, string][] = [
    [
      "This week",
      first === undefined
        ? "Nothing due"
        : `${String(week.length)} ${week.length === 1 ? "job" : "jobs"} · ${dayName(first.due_on, today)}`,
    ],
  ];
  const service = filter.care.find((item) => item.media_id === null && item.care === "service");
  if (service !== undefined) lines.push(["Next service", dayName(service.due_on, today)]);
  const held = new Set(
    filter.care
      .filter((item) => item.due === "held" && item.media_id !== null)
      .map((item) => item.media_id),
  ).size;
  lines.push([
    "Media",
    `${String(filter.media.length)}${held === 0 ? "" : ` · ${String(held)} on hold`}`,
  ]);
  if (filter.flow !== null) {
    lines.push([
      "Flow",
      `${filter.flow.charAt(0).toUpperCase()}${filter.flow.slice(1)} at the last check`,
    ]);
  }
  return lines;
}

/** The trend tiles' columns: one row up to 6 tiles, else two even rows. */
function tileColumns(count: number): number {
  return count <= 6 ? count : Math.ceil(count / 2);
}

const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });

/** A calendar tile with the day a job is due, its head coloured when the job is due or late. */
function dueDate(item: CareItem, today: string): TemplateResult {
  const day = utcDay(item.due_on);
  return html`<div
    class="due-date ${item.due}"
    role="img"
    aria-label="${careLabel(item)}: ${dueWhen(item, today)}"
  >
    <span class="weekday">${WEEKDAY.format(day)}</span>
    <span class="day">${String(day.getUTCDate())}</span>
    <span class="month">${MONTH.format(day)}</span>
  </div>`;
}

/** A YYYY-MM-DD day at midnight UTC. */
function utcDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

/** How a reading moved since the test before it. */
export function readingChange(reading: LatestReading): string {
  if (reading.previous === null) return "";
  if (reading.value === reading.previous) return "same";
  return `${reading.value > reading.previous ? "↑" : "↓"} from ${String(reading.previous)}`;
}

function renderReading(reading: LatestReading): TemplateResult {
  const change = readingChange(reading);
  return html`<div class="reading ${reading.level ?? ""}" data-reading=${reading.key}>
    <span class="name">${reading.name}</span>
    <strong
      >${String(reading.value)}${
        reading.unit === "" ? nothing : html` <span class="muted">${reading.unit}</span>`
      }</strong
    >
    ${change === "" ? nothing : html`<span class="muted">${change}</span>`}
  </div>`;
}
