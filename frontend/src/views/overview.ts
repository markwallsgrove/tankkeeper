import {
  mdiAirFilter,
  mdiAlertCircleOutline,
  mdiAlertOutline,
  mdiCheckCircleOutline,
  mdiCheckboxMarkedCircleOutline,
  mdiHelpCircleOutline,
} from "@mdi/js";
import { css, html, nothing, type TemplateResult } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import type { TankkeeperApi } from "../api";
import { TkView, openChat, shared } from "../base";
import {
  CAMERA,
  CHAT,
  CHECK,
  CLOSE,
  DOSE,
  PLUS,
  TEST,
  icon,
  iconButton,
  textButton,
} from "../buttons";
import {
  LABELS,
  cycleLanes,
  parameterCharts,
  renderChart,
  renderSpark,
  trendTiles,
  type TestValue,
  type TrendTile,
} from "../charts";
import { careLabel, daysLeft, dueChip, dueWhen, filterForTask, nextJob, used } from "../filters";
import { addDays, changeText, dayName, isoDate, shortTime, sourceText } from "../format";
import "../tk-history";
import { kindOf } from "../tk-week";
import "./camera";
import "./feeding";
import type {
  CameraInfo,
  CareItem,
  CheckIn,
  FilterInfo,
  ClaudeSettings,
  Level,
  PhotoCheck,
  LightInfo,
  LogEntry,
  Plan,
  Proposal,
  RuleResult,
  Stage,
  Status,
  Task,
  TankFilter,
  TankInfo,
  Values,
} from "../types";

export const WEEK_DAYS = 7;
export const LIGHT_DAYS = 30;
export const CHART_DAYS = 60;

const LEVELS: Record<Level, string> = { on_course: "On course", watch: "Watch", act: "Act" };
const STAGES: Record<Stage, string> = { cycling: "Cycling", cycled: "Cycled" };
const LEVEL_ICONS: Record<Level, string> = {
  on_course: mdiCheckCircleOutline,
  watch: mdiAlertOutline,
  act: mdiAlertCircleOutline,
};
/** The icon of each kind of task. */
const TASK_ICONS: Record<ReturnType<typeof kindOf>, string> = {
  test: TEST,
  dose: DOSE,
  task: mdiCheckboxMarkedCircleOutline,
};
/** A tile's level in a word. */
const TILE_WORDS: Record<Level, string> = { on_course: "OK", watch: "Watch", act: "Act" };
/** How many on-course reasons the status card lists before "more". */
const REASONS_SHOWN = 4;

/** The tank at a glance: status, tasks, charts and what is waiting for the Member. */
export class TkOverview extends TkView {
  static override properties = {
    ...TkView.properties,
    status: { state: true },
    tank: { state: true },
    plan: { state: true },
    log: { state: true },
    lights: { state: true },
    filters: { state: true },
    proposals: { state: true },
    camera: { state: true },
    claude: { state: true },
    result: { state: true },
    allReasons: { state: true },
  };

  static override styles = [
    shared,
    css`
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
      #analyse {
        display: grid;
        justify-items: end;
        gap: var(--tk-space-1);
        text-align: right;
      }
      #analyse p {
        margin: 0;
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
      #status {
        border-color: transparent;
        background: var(--secondary-background-color);
        padding: var(--tk-space-5);
        margin: 0 0 var(--tk-space-5);
      }
      #status.on_course {
        background: var(--tk-ok-tint);
      }
      #status.watch {
        background: var(--tk-watch-tint);
      }
      #status.act {
        background: var(--tk-act-tint);
      }
      #status.on_course .head {
        color: var(--tk-ok);
      }
      #status.watch .head {
        color: var(--tk-watch);
      }
      #status.act .head {
        color: var(--tk-act);
      }
      #status .head .when {
        flex: 1 1 240px;
        color: var(--secondary-text-color);
      }
      #status .head {
        flex-wrap: wrap;
        justify-content: flex-start;
        gap: var(--tk-space-3);
      }
      #status .head svg {
        width: 28px;
        height: 28px;
        fill: currentColor;
      }
      #status .level {
        font: var(--tk-type-title);
      }
      #status .body {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
        gap: var(--tk-space-4);
        align-items: start;
        margin-top: var(--tk-space-4);
      }
      #status ul {
        margin: 0;
      }
      #status .more {
        border: none;
        background: none;
        padding: 0;
        font: inherit;
        color: var(--secondary-text-color);
        cursor: pointer;
      }
      #status li {
        border: none;
        padding: var(--tk-space-1) 0;
      }
      #status .check-in {
        display: flex;
        flex-direction: column;
        gap: var(--tk-space-2);
        padding: var(--tk-space-4) var(--tk-space-5);
        border-radius: var(--tk-radius-control);
        background: var(--card-background-color, #fff);
      }
      #status .check-in .values {
        display: grid;
        grid-template-columns: max-content max-content;
        gap: var(--tk-space-1) var(--tk-space-5);
        margin: 0;
      }
      #status .check-in dd {
        margin: 0;
      }
      #status .chip {
        font: var(--tk-type-meta);
        border-radius: 999px;
        padding: 2px 10px;
        white-space: nowrap;
      }
      #status .chip.on_course {
        color: var(--tk-ok);
        background: var(--tk-ok-tint);
      }
      #status .chip.watch {
        color: var(--tk-watch);
        background: var(--tk-watch-tint);
      }
      #status .chip.act {
        color: var(--tk-act);
        background: var(--tk-act-tint);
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
        flex: 1 1 220px;
        grid-template-columns: auto minmax(0, 1fr);
        gap: var(--tk-space-2) var(--tk-space-4);
        margin: 0;
        padding-left: var(--tk-space-5);
        border-left: 1px solid var(--divider-color);
        font: var(--tk-type-body);
      }
      #filters .summary dt {
        color: var(--secondary-text-color);
      }
      #filters .summary dd {
        margin: 0;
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
        grid-template-columns: minmax(0, 13rem) minmax(4rem, 1fr) auto;
        overflow-wrap: normal;
        gap: var(--tk-space-4);
        align-items: center;
        font: var(--tk-type-body);
      }
      #filters .jobs li > span:first-child {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      #filters .jobs .muted {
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
      #week .days > li {
        display: grid;
        grid-template-columns: 3.5rem minmax(0, 1fr);
        gap: var(--tk-space-3);
        padding: var(--tk-space-3) 0;
      }
      #week .when {
        display: grid;
        line-height: 1.2;
      }
      #week .weekday {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta);
        text-transform: uppercase;
      }
      #week .date {
        font: var(--tk-type-section);
      }
      #week .items {
        display: grid;
        gap: var(--tk-space-2);
      }
      #week .items li {
        display: flex;
        align-items: center;
        gap: var(--tk-space-3);
        padding: 0;
        border: none;
      }
      #week .time {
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
  declare lights: LightInfo | undefined;
  declare filters: FilterInfo | undefined;
  declare proposals: Proposal[];
  declare camera: CameraInfo | undefined;
  declare claude: ClaudeSettings | undefined;
  /** The check Analyse tank now last ran. */
  declare result: PhotoCheck | undefined;
  /** Whether the status card lists every on-course reason, not only the first few. */
  declare allReasons: boolean;

  constructor() {
    super();
    this.status = undefined;
    this.tank = undefined;
    this.plan = undefined;
    this.log = [];
    this.lights = undefined;
    this.filters = undefined;
    this.proposals = [];
    this.camera = undefined;
    this.claude = undefined;
    this.result = undefined;
    this.allReasons = false;
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const today = isoDate(new Date(), api.timeZone);
    const [status, tank, plan, log, lights, filters, proposals, camera, claude] = await Promise.all(
      [
        api.call<Status>("get_status"),
        api.call<TankInfo>("get_tank"),
        api.call<Plan>("get_plan", { start: today, end: addDays(today, WEEK_DAYS) }),
        api.call<{ entries: LogEntry[] }>("get_log", {
          kind: "test",
          since: addDays(today, -CHART_DAYS),
          limit: 500,
        }),
        api.call<LightInfo>("get_light", { days: LIGHT_DAYS }),
        api.call<FilterInfo>("get_filter"),
        api.call<{ proposals: Proposal[] }>("list_proposals", { state: "pending" }),
        api.call<CameraInfo>("get_camera"),
        api.call<ClaudeSettings>("get_claude"),
      ],
    );
    return () => {
      this.status = status;
      this.tank = tank;
      this.plan = plan;
      this.log = log.entries;
      this.lights = lights;
      this.filters = filters;
      this.proposals = proposals.proposals;
      this.camera = camera;
      this.claude = claude;
    };
  }

  private async act(action: (api: TankkeeperApi) => Promise<unknown>): Promise<void> {
    if (await this.run(action)) this.changed();
  }

  /** The day and the stage, with Analyse tank now beside them. */
  /** The status card, first on the page: the level, the day and stage, Analyse tank now, the check-in and why. */
  private renderStatus(status: Status, lights: LightInfo): TemplateResult {
    const level = status.status === null ? "Not checked yet" : LEVELS[status.status];
    const parts = new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "short",
      timeZone: this.api?.timeZone,
    }).formatToParts(new Date());
    const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
    const day = [
      `${part("weekday")} ${part("day")} ${part("month")}`,
      status.stage === null ? "" : STAGES[status.stage],
    ]
      .filter((item) => item !== "")
      .join(" · ");
    return html`<section
      id="status"
      class=${status.status === null ? "status" : `status ${status.status}`}
    >
      <div class="head">
        ${icon(status.status === null ? mdiHelpCircleOutline : LEVEL_ICONS[status.status])}
        <span class="level">${level}</span>
        <span class="when"
          ><span class="day">${day}</span
          >${status.checked === null ? nothing : html` · <span class="checked">Checked ${checkedTime(status.checked)}</span>`}</span
        >
        ${this.renderAnalyse(lights)}
      </div>
      <div class="body">
        ${status.check_in === null ? nothing : renderCheckIn(status.check_in)}
        ${this.renderWhy(status.rules)}
      </div>
    </section>`;
  }

  /** Why the tank has its status: each problem with what to do, or else the first few on-course reasons. */
  private renderWhy(rules: readonly RuleResult[]): TemplateResult {
    const problems = rules.filter((rule) => rule.level !== "on_course");
    if (problems.length > 0) {
      return html`<ul class="why">
        ${problems.map(
          (rule) =>
            html`<li>
              <strong>${LEVELS[rule.level]}</strong> ${rule.reason}
              ${rule.action === null ? nothing : html`<div>${rule.action}</div>`}
            </li>`,
        )}
      </ul>`;
    }
    const shown = this.allReasons ? rules : rules.slice(0, REASONS_SHOWN);
    const hidden = rules.length - shown.length;
    return html`<ul class="why">
      ${shown.map((rule) => html`<li>${rule.reason}</li>`)}
      ${
        hidden === 0
          ? nothing
          : html`<li>
              <button
                class="more"
                type="button"
                @click=${() => {
                  this.allReasons = true;
                }}
              >
                + ${hidden} more on course
              </button>
            </li>`
      }
    </ul>`;
  }

  /** Why Analyse tank now can't run, or undefined when it can. */
  private analyseBlocked(lights: LightInfo): string | undefined {
    if (this.busy) return "A check is running.";
    const dark = lights.lights.length > 0 && lights.lights.every((light) => light.state !== "on");
    return dark ? "Every light is off, so the camera sees nothing." : undefined;
  }

  private scrollToCamera(event: Event): void {
    event.preventDefault();
    this.renderRoot.querySelector("tk-camera")?.scrollIntoView({ block: "start" });
  }

  /** Analyse tank now: a photo check from the Overview, and why it can't run. */
  private renderAnalyse(lights: LightInfo): TemplateResult | typeof nothing {
    const { claude } = this;
    if (this.camera?.camera == null || claude === undefined) return nothing;
    const blocked = this.analyseBlocked(lights);
    return html`<div id="analyse">
      ${textButton({
        icon: CAMERA,
        label: "Analyse tank now",
        className: "analyse",
        primary: true,
        disabled: blocked !== undefined,
        onClick: () =>
          void this.act(async (api) => {
            this.result = await api.call<PhotoCheck>("check_now");
          }),
      })}
      ${blocked === undefined ? nothing : html`<p class="muted reason">${blocked}</p>`}
      ${
        claude.ai_task === null
          ? html`<p class="muted no-ai-task">
              No AI task entity is set, so a check takes a photo but Claude does not look at it.
            </p>`
          : nothing
      }
    </div>`;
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
    return filterForTask(task.text, this.filters?.filters ?? []);
  }

  /**
   * Record filter care, then complete the tasks it was for. The form closes once the care is
   * recorded, so a task that fails to complete leaves its error on the view, not a Save that would
   * record the care twice.
   */
  private async recordCare(args: Values, tasks: readonly Task[]): Promise<boolean> {
    const care = { recorded: false };
    const done = await this.run(async (api) => {
      await api.call("record_filter_check", args);
      care.recorded = true;
      for (const task of tasks) await api.call("complete_task", { task_id: task.id });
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

  /** The buttons of an open task: Skip, and Done, or Record what you did on a filter task. */
  private taskActions(task: Task, filter: TankFilter | undefined): TemplateResult {
    const skip = html`<button
      class="skip"
      ?disabled=${this.busy}
      @click=${() => void this.act((api) => api.call("skip_task", { task_id: task.id }))}
    >
      Skip
    </button>`;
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
                  html`<dt>${term}</dt>
                    <dd>${value}</dd>`,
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

  /** The tasks after today, by day, each with an icon for its kind. */
  private renderWeek(week: Task[]): TemplateResult {
    const days = [...new Set(week.map((task) => task.date))];
    return html`<section id="week">
      <h2>Next 7 days</h2>
      ${week.length === 0 ? html`<p class="muted">No tasks</p>` : nothing}
      <ol class="days">
        ${days.map(
          (day) =>
            html`<li class="day">
              <div class="when">
                <span class="weekday">${WEEKDAY.format(utcDay(day))}</span>
                <span class="date">${String(utcDay(day).getUTCDate())}</span>
              </div>
              <ul class="items">
                ${week
                  .filter((task) => task.date === day)
                  .map(
                    (task) =>
                      html`<li>
                        <span class="ico small">${icon(TASK_ICONS[kindOf(task)])}</span>
                        ${task.time === null ? nothing : html`<span class="muted time">${task.time}</span>`}
                        <span>${task.text}</span>
                      </li>`,
                  )}
              </ul>
            </li>`,
        )}
      </ol>
    </section>`;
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
          onClick: () => void this.act((api) => api.reject(proposal.proposal_id)),
        })}
        ${iconButton({
          icon: CHECK,
          label: "Accept",
          className: "accept",
          disabled: this.busy,
          onClick: () => void this.act((api) => api.accept(proposal.proposal_id)),
        })}
      </div>
    </li>`;
  }

  override render(): TemplateResult {
    const { status, tank, plan, lights } = this;
    if (status === undefined || tank === undefined || plan === undefined || lights === undefined) {
      return this.error
        ? html`<p class="error">${this.error}</p>`
        : html`<p class="muted">Loading</p>`;
    }
    const today = isoDate(new Date(), this.api?.timeZone);
    const todays = plan.tasks.filter((task) => task.date === today);
    const week = plan.tasks.filter((task) => task.date > today);
    return html`
      ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
      ${this.renderStatus(status, lights)} ${this.renderResult()}
      <div class="now">
        <section id="today">
          <div class="sec-head">
            <h2>Tasks today</h2>
            <span class="muted count"
              >${todays.length} ${todays.length === 1 ? "task" : "tasks"}</span
            >
          </div>
          ${todays.length === 0 ? html`<p class="muted">No tasks today</p>` : nothing}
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
      ${this.renderTrends(status)}
      <div class="pair">${this.renderFilters(todays)} ${this.renderWeek(week)}</div>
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

/** What the newest water test changed: the status, each value before and after, and the rules it moved. */
function renderCheckIn(found: CheckIn): TemplateResult {
  const moved = found.before !== found.after;
  return html`<div class="check-in">
    <div class="muted">Since your water test at ${testedAt(found.time)}</div>
    <div>
      ${
        moved
          ? html`The status went from <strong>${LEVELS[found.before]}</strong> to
              <strong>${LEVELS[found.after]}</strong>.`
          : html`The status stayed <strong>${LEVELS[found.after]}</strong>.`
      }
    </div>
    <dl class="values">
      ${found.values.map(
        (value) =>
          html`<dt class="muted">
              ${value.name in LABELS ? LABELS[value.name as TestValue] : value.name}
            </dt>
            <dd>
              ${
                value.before === null
                  ? html`<strong>${value.after}</strong> <span class="muted">first test</span>`
                  : html`${value.before} → <strong>${value.after}</strong>`
              }
            </dd>`,
      )}
    </dl>
    ${
      found.rules.length === 0
        ? nothing
        : html`<ul class="changes">
            ${found.rules.map(
              (change) =>
                html`<li>
                  ${levelChip(change.before)} → ${levelChip(change.after)} ${change.reason}
                </li>`,
            )}
          </ul>`
    }
  </div>`;
}

/** A rule's level as a coloured chip. null: the rule had no result. */
function levelChip(level: Level | null): TemplateResult {
  return level === null
    ? html`<span class="chip muted">No result</span>`
    : html`<span class="chip ${level}">${LEVELS[level]}</span>`;
}

/** When the status was checked: the time alone today, else the date and time. */
/** When a water test was, such as "20:38", or "20:38 on 2 Dec" before today. */
function testedAt(time: string): string {
  const full = shortTime(time);
  const day = full.slice(0, 10);
  const today = isoDate(new Date());
  return day === today
    ? full.slice(11)
    : `${full.slice(11)} on ${dayName(day, today).replace(/^\S+ /, "")}`;
}

function checkedTime(time: string): string {
  const full = shortTime(time);
  return full.startsWith(isoDate(new Date())) ? full.slice(11) : full;
}
