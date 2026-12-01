import {
  mdiAlertCircleOutline,
  mdiAlertOutline,
  mdiCheckCircleOutline,
  mdiCheckboxMarkedCircleOutline,
  mdiHelpCircleOutline,
} from "@mdi/js";
import { css, html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { TankkeeperApi } from "../api";
import { TkView, openChat, openGallery, shared } from "../base";
import {
  CAMERA,
  CHAT,
  CHECK,
  CLOSE,
  DOSE,
  SKIP,
  TEST,
  icon,
  iconButton,
  textButton,
} from "../buttons";
import {
  cycleChart,
  parameterCharts,
  renderChart,
  renderSpark,
  trendTiles,
  type TrendTile,
} from "../charts";
import { careLabel, daysLeft, dueWhen, nextJob, ring, used } from "../filters";
import { addDays, changeText, dayName, isoDate, shortTime, sourceText } from "../format";
import "../tk-history";
import { kindOf } from "../tk-week";
import "./camera";
import type {
  CameraInfo,
  CareItem,
  FilterInfo,
  ClaudeSettings,
  Level,
  PhotoCheck,
  LightInfo,
  LogEntry,
  Plan,
  Proposal,
  Stage,
  Status,
  Task,
  TankFilter,
  TankInfo,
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
  };

  static override styles = [
    shared,
    css`
      :host {
        container-type: inline-size;
      }
      .columns {
        display: grid;
        grid-template-columns: 5fr 7fr;
        gap: var(--tk-space-6);
        align-items: start;
      }
      @container (max-width: 860px) {
        .columns {
          grid-template-columns: minmax(0, 1fr);
          gap: 0;
        }
      }
      .page-head {
        margin-bottom: var(--tk-space-5);
      }
      .page-head h2 {
        font: var(--tk-type-title);
        margin: 0 0 var(--tk-space-1);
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
      #status .head .checked {
        color: var(--secondary-text-color);
      }
      #status .head {
        justify-content: flex-start;
        gap: var(--tk-space-3);
      }
      #status .head svg {
        width: 28px;
        height: 28px;
        fill: currentColor;
      }
      #status .level {
        flex: 1;
        font: var(--tk-type-title);
      }
      #status ul {
        margin: 0;
      }
      #status li {
        border: none;
        padding: var(--tk-space-1) 0;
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
      section.plain {
        background: none;
        border: none;
        padding: 0;
      }
      .tiles {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
        gap: var(--tk-space-4);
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
      #filters .when {
        font: var(--tk-type-label);
        color: var(--tk-ok);
      }
      #filters .when.due {
        color: var(--tk-watch);
      }
      #filters .when.late {
        color: var(--tk-act);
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
        gap: var(--tk-space-4);
        align-items: center;
        font: var(--tk-type-body);
      }
      #filters .jobs .muted {
        text-align: right;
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
      #filters .bar.held span {
        background: var(--secondary-text-color);
      }
      svg.ring .track {
        stroke: var(--divider-color);
      }
      svg.ring .arc {
        stroke: var(--tk-ok);
      }
      svg.ring.due .arc {
        stroke: var(--tk-watch);
      }
      svg.ring.late .arc {
        stroke: var(--tk-act);
      }
      svg.ring.held .arc {
        stroke: var(--secondary-text-color);
      }
      svg.ring text {
        fill: var(--primary-text-color);
      }
      svg.ring .days {
        font: var(--tk-type-title);
      }
      svg.ring .unit {
        fill: var(--secondary-text-color);
        font: var(--tk-type-meta);
      }
      #photo .body {
        display: flex;
        flex-wrap: wrap;
        gap: var(--tk-space-5);
        align-items: flex-start;
      }
      #photo button.open {
        display: block;
        flex: 1 1 260px;
        max-width: 480px;
        padding: 0;
        border: none;
        min-height: 0;
        background: none;
        border-radius: var(--tk-radius-control);
        overflow: hidden;
      }
      #photo img {
        display: block;
        width: 100%;
        aspect-ratio: 16 / 9;
        object-fit: cover;
      }
      #photo p {
        flex: 1 1 160px;
        margin: 0;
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

  /** The day and the stage, above the status. */
  private renderHead(status: Status): TemplateResult {
    const parts = new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "short",
      timeZone: this.api?.timeZone,
    }).formatToParts(new Date());
    const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
    const day = `${part("weekday")} ${part("day")} ${part("month")}`;
    return html`<div class="page-head">
      <h2>Today</h2>
      <div class="muted">
        ${[day, status.stage === null ? "" : STAGES[status.stage]].filter((item) => item !== "").join(" · ")}
      </div>
    </div>`;
  }

  private renderStatus(status: Status): TemplateResult {
    const level = status.status === null ? "Not checked yet" : LEVELS[status.status];
    return html`<section
      id="status"
      class=${status.status === null ? "status" : `status ${status.status}`}
    >
      <div class="head">
        ${icon(status.status === null ? mdiHelpCircleOutline : LEVEL_ICONS[status.status])}
        <span class="level">${level}</span>
        ${status.checked === null ? nothing : html`<span class="muted checked">Checked ${checkedTime(status.checked)}</span>`}
      </div>
      <ul>
        ${status.rules
          .filter((rule) => rule.level !== "on_course")
          .map(
            (rule) =>
              html`<li>
                <strong>${LEVELS[rule.level]}</strong> ${rule.reason}
                ${rule.action === null ? nothing : html`<div>${rule.action}</div>`}
              </li>`,
          )}
      </ul>
    </section>`;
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

  /** Analyse tank now: a photo check from the Overview, and what it found. */
  private renderAnalyse(lights: LightInfo): TemplateResult | typeof nothing {
    const { claude, result } = this;
    if (this.camera?.camera == null || claude === undefined) return nothing;
    const blocked = this.analyseBlocked(lights);
    return html`<section id="analyse">
      <div class="row">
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
      </div>
      ${blocked === undefined ? nothing : html`<p class="muted reason">${blocked}</p>`}
      <p class="muted cost">
        Each check uses paid Anthropic API usage and counts toward Claude's daily cap of
        ${String(claude.daily_cap)}.
      </p>
      ${
        claude.ai_task === null
          ? html`<p class="muted no-ai-task">
              No AI task entity is set, so a check takes a photo but Claude does not look at it.
            </p>`
          : nothing
      }
      ${
        result === undefined
          ? nothing
          : html`<div class="result">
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
            </div>`
      }
    </section>`;
  }

  private renderTask(task: Task, buttons: boolean): TemplateResult {
    return html`<li class="task">
      <div class="row">
        <span class="ico">${icon(TASK_ICONS[kindOf(task)])}</span>
        <span class="grow">
          <div>${task.text}</div>
          ${task.time === null ? nothing : html`<div class="muted">${task.time}</div>`}
        </span>
        ${
          buttons && task.state === "open"
            ? html`<div class="actions">
                ${iconButton({
                  icon: SKIP,
                  label: "Skip",
                  className: "skip",
                  disabled: this.busy,
                  onClick: () =>
                    void this.act((api) => api.call("skip_task", { task_id: task.id })),
                })}
                ${iconButton({
                  icon: CHECK,
                  label: "Complete",
                  className: "complete",
                  disabled: this.busy,
                  onClick: () =>
                    void this.act((api) => api.call("complete_task", { task_id: task.id })),
                })}
              </div>`
            : html`<span class="muted">${task.state === "open" ? "" : task.state}</span>`
        }
      </div>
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
          : html`<div class="tiles">${tiles.map((tile) => this.renderTile(tile))}</div>`
      }
    </section>`;
  }

  /**
   * Each filter: a ring for the next job with a summary beside it, then a bar for each other job, held ones last.
   * The arc and the bars are the time used since the job was last done.
   */
  private renderFilters(): TemplateResult | typeof nothing {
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
              ${ring(next, 72)}
              <div class="next">
                <span class="muted">${filter.name}</span>
                <strong>${careLabel(next)}</strong>
                <span class="when ${next.due}">${dueWhen(next, info.today)}</span>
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
          ${
            rows.length === 0
              ? nothing
              : html`<ul class="jobs">
                  ${rows.map(
                    (item) =>
                      html`<li data-care="${item.care}:${item.media_id ?? ""}">
                        <span>${careLabel(item)}</span>
                        <span class="bar ${item.due}"
                          ><span style="width: ${String(Math.round(used(item) * 100))}%"></span
                        ></span>
                        <span class="muted">${dueWhen(item, info.today)}</span>
                      </li>`,
                  )}
                </ul>`
          }
        </div>`;
      })}
    </section>`;
  }

  /** The latest photo the camera kept, which opens the gallery. */
  private renderPhoto(): TemplateResult | typeof nothing {
    const camera = this.camera;
    if (camera?.camera == null) return nothing;
    const latest = camera.latest;
    return html`<section id="photo">
      <div class="sec-head">
        <h2>Latest photo</h2>
        ${latest === null ? nothing : html`<span class="muted">${shortTime(latest.time)}</span>`}
      </div>
      <div class="body">
        ${
          latest?.photo_url == null
            ? html`<p class="muted">
                ${latest === null ? "No photo kept yet" : "The latest check kept no photo"}
              </p>`
            : html`<button
                class="open"
                aria-label="Open the photos"
                @click=${() => {
                  openGallery(this);
                }}
              >
                <img src=${latest.photo_url} alt=${`The tank at ${shortTime(latest.time)}`} />
              </button>`
        }
        ${latest?.summary == null ? nothing : html`<p>${latest.summary}</p>`}
      </div>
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
      <div class="columns">
        <div class="main">
          ${this.renderHead(status)} ${this.renderStatus(status)} ${this.renderAnalyse(lights)}
          <section id="today">
            <div class="sec-head">
              <h2>Tasks</h2>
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
        <div class="side">
          ${this.renderTrends(status)} ${this.renderFilters()} ${this.renderPhoto()}
        </div>
      </div>
      <section id="cycle">
        <h2>Cycle</h2>
        ${renderChart(cycleChart(this.log, status.settings), "Cycle")}
      </section>
      ${this.renderParameters(status, tank)}
      <section id="week">
        <h2>Next 7 days</h2>
        ${week.length === 0 ? html`<p class="muted">No tasks</p>` : nothing}
        <ul>
          ${week.map(
            (task) =>
              html`<li>
                <span class="muted">${task.date}</span> ${task.time ?? ""} ${task.text}
              </li>`,
          )}
        </ul>
      </section>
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

/** When the status was checked: the time alone today, else the date and time. */
function checkedTime(time: string): string {
  const full = shortTime(time);
  return full.startsWith(isoDate(new Date())) ? full.slice(11) : full;
}
