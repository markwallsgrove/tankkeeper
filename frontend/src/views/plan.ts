import { mdiCheckboxMarkedCircleOutline } from "@mdi/js";
import { css, html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { TankkeeperApi } from "../api";
import {
  SUITCASE,
  WHILE_AWAY,
  awayAhead,
  awayDays,
  awayHeadline,
  awayNote,
  awayOn,
  awayRange,
  awayStyles,
  edgeLabel,
} from "../away";
import { TkView, shared } from "../base";
import {
  CHECK,
  CLOSE,
  DELETE,
  DELETE_LATER,
  DOSE,
  HISTORY,
  PENCIL,
  PIN,
  PLUS,
  SKIP,
  TEST,
  UNPIN,
  icon,
  iconButton,
  textButton,
} from "../buttons";
import { addDays, dayName, dayTitle, isoDate } from "../format";
import { railStyles } from "../rail";
import { facts } from "../settings";
import "../tk-away-form";
import "../tk-history";
import "../tk-menu";
import type { MenuItem } from "../tk-menu";
import { REPEAT, kindOf } from "../tk-week";
import type { Away, AwayList, Field, Plan, Series, Task, TaskDose, Values } from "../types";

export const PLAN_DAYS = 28;
/** The days from today that show on the rail even with nothing planned. */
const WEEK_DAYS = 7;

const KIND_ICONS = { test: TEST, dose: DOSE, task: mdiCheckboxMarkedCircleOutline };
const STATES: Record<Task["state"], string> = {
  open: "",
  complete: "Done",
  skip: "Skipped",
  missed: "Missed",
};
const DONE: Record<Task["state"], string> = {
  open: "is still planned",
  complete: "is done",
  skip: "is skipped",
  missed: "was missed",
};

/** A row on the rail: a day, or the days of an away period as one band. */
type RailRow = { day: string } | { away: Away };

/** A product in use, to pick for a dose. */
interface Product {
  id: string;
  name: string;
}

/** What Add makes: a to-do, with its own text, or a dose of a product. */
type AddKind = "todo" | "dose";

const TEXT: Field = { name: "text", label: "Task", type: "text", keep: true };
const DATE: Field = { name: "date", label: "Date", type: "date" };
const SLOT: Field = { name: "slot", label: "Slot", type: "select", options: ["task", "dose"] };
const STATE: Field = {
  name: "state",
  label: "State",
  type: "select",
  options: ["open", "complete", "skip"],
};
const NOTE: Field = { name: "note", label: "Note", type: "text" };
const SCOPE: Field = {
  name: "scope",
  label: "Apply to (the repeat changes only for this and later ones)",
  type: "select",
  options: ["this", "future"],
  required: true,
};
const REPEAT_FIELDS: Field[] = [
  { name: "every_days", label: "Repeat every N days", type: "number", step: "1" },
  { name: "weekdays", label: "Or repeat weekly on", type: "weekdays" },
  { name: "until", label: "Repeat until", type: "date" },
];

/** The product and amount of a dose, picked from the products in use. A to-do may leave them out. */
function doseFields(products: Product[], required: boolean): Field[] {
  return [
    {
      name: "product_id",
      label: "Product",
      type: "select",
      options: products.map((product) => product.id),
      labels: Object.fromEntries(products.map((product) => [product.id, product.name])),
      required,
    },
    { name: "amount_ml", label: "Amount (ml)", type: "number", step: "any", required },
  ];
}

/** The fields of Add: a to-do's text, or a dose's product and amount. */
export function addFields(kind: AddKind, products: Product[]): Field[] {
  const what = kind === "dose" ? doseFields(products, true) : [{ ...TEXT, required: true }];
  return [...what, DATE, NOTE, ...REPEAT_FIELDS];
}

/**
 * The fields of Edit. A dose changes its product and amount, not its text. A to-do changes its text, or becomes a
 * dose once it has a product and amount. An occurrence of a repeating task also says what to apply the change to.
 */
export function editFields(task: Task, products: Product[], repeating: boolean): Field[] {
  const what =
    task.dose === null
      ? [TEXT, ...doseFields(products, false), DATE, SLOT]
      : [...doseFields(products, true), DATE];
  return [...what, STATE, NOTE, ...(repeating ? [SCOPE, ...REPEAT_FIELDS] : [])];
}

/**
 * The form's values as add_task and update_task take them. A product and amount become one dose, which takes the
 * place of text and slot; an edit sends the whole dose when either part changed.
 */
export function taskArgs(values: Values, before: TaskDose | null): Values {
  const { product_id: productId, amount_ml: amountMl, ...rest } = values;
  if (productId === undefined && amountMl === undefined) return rest;
  delete rest.text;
  delete rest.slot;
  return {
    ...rest,
    dose: { product_id: productId ?? before?.product_id, amount_ml: amountMl ?? before?.amount_ml },
  };
}

/** A task's values with its dose's product and amount as fields of their own. */
function taskValues(task: Task): Values {
  return { ...task, product_id: task.dose?.product_id, amount_ml: task.dose?.amount_ml };
}

const REMINDER_FIELDS: Field[] = [
  { name: "notify", label: "Notify services for reminders", type: "list" },
  { name: "status_notify", label: "Notify services for status alerts", type: "list" },
  { name: "task_time", label: "Task reminder time", type: "time" },
  { name: "dose_time", label: "Dose reminder time", type: "time" },
  { name: "resend_time", label: "Resend open tasks at", type: "time" },
];

/**
 * The plan for the next four weeks on a rail of days: every day this week, then the days with tasks.
 * An open task from today or earlier is ticked off from its row; skip, edit, history and remove sit in its ⋮ menu.
 * A repeating task's occurrence is changed or removed alone, or with every later one.
 * Away periods show as cards above the week, hatched days in it, and one band on the rail.
 * The reminder settings show read-only.
 */
export class TkPlan extends TkView {
  static override properties = {
    ...TkView.properties,
    plan: { state: true },
    away: { state: true },
    today: { state: true },
    day: { state: true },
    products: { state: true },
    addKind: { state: true },
  };

  static override styles = [
    shared,
    railStyles,
    awayStyles,
    css`
      .head .actions {
        gap: var(--tk-space-2, 8px);
      }
      .away-card {
        display: flex;
        gap: var(--tk-space-3, 12px);
        align-items: flex-start;
        padding: var(--tk-space-3, 12px) var(--tk-space-4, 16px);
        margin-bottom: var(--tk-space-3, 12px);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-card, 12px);
      }
      .away-card .grow {
        display: grid;
        gap: var(--tk-space-1, 4px);
      }
      .away-card h3 {
        margin: 0;
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
        font-weight: 600;
      }
      .away-card .range {
        font: var(--tk-type-body, 400 16px / 1.5 sans-serif);
        font-weight: 600;
      }
      .away-card dl.facts {
        margin: var(--tk-space-2, 8px) 0 0;
      }
      .away-card tk-history {
        margin-top: var(--tk-space-2, 8px);
      }
      .day h3 .edge {
        margin-left: var(--tk-space-1, 4px);
        font-weight: 400;
        color: var(--secondary-text-color);
      }
      li.away-band {
        display: flex;
        gap: var(--tk-space-3, 12px);
        align-items: flex-start;
        margin: var(--tk-space-2, 8px) 0;
        padding: var(--tk-space-3, 12px) var(--tk-space-4, 16px);
        border-radius: var(--tk-radius-card, 12px);
        border: none;
      }
      li.away-band svg.icon {
        width: 20px;
        height: 20px;
        color: var(--secondary-text-color);
      }
      li.away-band .grow {
        display: grid;
        gap: var(--tk-space-1, 4px);
      }
      li.away-band strong {
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
      }
      @media (max-width: 600px) {
        .away-card .wide-only {
          display: none;
        }
      }
      .title p {
        margin: 2px 0 0;
      }
      .today .item.open .dot {
        border-color: var(--tk-accent, var(--primary-color));
      }
      .item.complete .name,
      .item.skip .name,
      .item.missed .name {
        color: var(--secondary-text-color);
      }
      .item.skip .name,
      .item.missed .name {
        text-decoration: line-through;
      }
      .name ha-svg-icon.repeat,
      .name ha-svg-icon.pinned {
        --mdc-icon-size: 16px;
        color: var(--secondary-text-color);
        vertical-align: -2px;
      }
      .item.skip .state,
      .item.missed .state {
        color: var(--secondary-text-color);
        background: var(--secondary-background-color, transparent);
      }
      .item .actions {
        flex-wrap: nowrap;
      }
      ha-icon-button.complete {
        --mdc-icon-button-size: 44px;
        color: var(--tk-accent-text, var(--primary-color));
        border: 2px solid var(--tk-accent, var(--primary-color));
        border-radius: 999px;
        box-sizing: border-box;
      }
      .day li.none {
        position: relative;
        padding: 0 0 var(--tk-space-3, 12px) calc(48px + 36px + 2 * var(--tk-space-3, 12px));
      }
      .end {
        margin: var(--tk-space-2, 8px) 0 0;
        padding-left: calc(48px + 36px + 2 * var(--tk-space-3, 12px));
      }
      .item tk-history {
        grid-column: 3 / -1;
      }
      .kind {
        display: inline-flex;
        margin-bottom: var(--tk-space-3, 12px);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-pill, 999px);
        overflow: hidden;
      }
      .kind button {
        font: inherit;
        padding: 4px 14px;
        border: none;
        color: var(--secondary-text-color);
        background: none;
        cursor: pointer;
      }
      .kind button[aria-pressed="true"] {
        color: var(--text-primary-color, #fff);
        background: var(--primary-color);
      }
    `,
  ];

  declare plan: Plan | undefined;
  declare away: Away[];
  declare today: string;
  declare day: string | undefined;
  declare products: Product[];
  declare addKind: AddKind;

  constructor() {
    super();
    this.plan = undefined;
    this.away = [];
    this.today = "";
    this.day = undefined;
    this.products = [];
    this.addKind = "todo";
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const start = isoDate(new Date(), api.timeZone);
    const [plan, away, products] = await Promise.all([
      api.call<Plan>("get_plan", { start, end: addDays(start, PLAN_DAYS - 1) }),
      api.call<AwayList>("list_away"),
      api.call<{ products: Product[] }>("list_products"),
    ]);
    return () => {
      this.plan = plan;
      this.away = away.away;
      this.products = products.products;
      this.today = start;
      if (this.day !== undefined && (this.day < start || this.day > plan.end)) this.day = undefined;
    };
  }

  private async save(tool: string, values: Values, taskId?: string): Promise<boolean> {
    if (taskId === undefined && Object.keys(values).length === 0) return false;
    const sent = Object.fromEntries(
      Object.entries(values).filter(([, value]) => !Array.isArray(value) || value.length > 0),
    );
    const args = taskId === undefined ? sent : { task_id: taskId, ...sent };
    const saved = await this.run((api) => api.call(tool, args));
    if (saved) this.changed();
    return saved;
  }

  /** Show every day, then scroll to the task's row. */
  private async showTask(taskId: string): Promise<void> {
    this.day = undefined;
    await this.updateComplete;
    this.renderRoot.querySelector(`li[data-task="${CSS.escape(taskId)}"]`)?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }

  /** Drop the day filter when the week starting on monday doesn't hold the day. */
  private keepDayIn(monday: string): void {
    if (this.day !== undefined && (this.day < monday || this.day > addDays(monday, 6))) {
      this.day = undefined;
    }
  }

  private pickDay(day: string): void {
    this.day = this.day === day ? undefined : day;
  }

  private menuItems(task: Task, series: Series | undefined): MenuItem[] {
    const items: MenuItem[] = [];
    if (task.state === "open") {
      items.push({
        icon: SKIP,
        label: "Skip",
        className: "skip",
        onClick: () => void this.act("skip_task", task.id),
      });
    }
    items.push(
      {
        icon: PENCIL,
        label: "Edit",
        className: "edit",
        onClick: () => {
          this.openDialog(`edit:${task.id}`);
        },
      },
      {
        icon: task.pinned ? UNPIN : PIN,
        label: task.pinned ? "Unpin" : "Pin",
        className: "pin",
        onClick: () => void this.save("update_task", { pinned: !task.pinned }, task.id),
      },
      {
        icon: HISTORY,
        label: "History",
        className: "history",
        onClick: () => {
          this.toggleHistory("tasks", task.id);
        },
      },
      {
        icon: DELETE,
        label: "Remove",
        className: "remove",
        confirm: "Remove this task?",
        onClick: () => void this.save("remove_task", {}, task.id),
      },
    );
    if (series !== undefined) {
      items.push({
        icon: DELETE_LATER,
        label: "Remove this and later",
        className: "remove-future",
        confirm: "Remove this and every later one?",
        onClick: () => void this.save("remove_task", { scope: "future" }, task.id),
      });
    }
    return items;
  }

  /** To-do or Dose, above Add's form. A dose takes a product in use, so with none it says where to add one. */
  private kindChoice(): TemplateResult {
    const kinds: [AddKind, string][] = [
      ["todo", "To-do"],
      ["dose", "Dose"],
    ];
    return html`<div class="kind" role="group" aria-label="What to add">
        ${kinds.map(
          ([kind, label]) =>
            html`<button
              type="button"
              class=${kind}
              aria-pressed=${String(this.addKind === kind)}
              @click=${() => {
                this.addKind = kind;
              }}
            >
              ${label}
            </button>`,
        )}
      </div>
      ${
        this.addKind === "dose" && this.products.length === 0
          ? html`<p class="muted">Add the product on the Tank page first.</p>`
          : this.addKind === "dose"
            ? html`<p class="muted">Ticking it off logs this dose.</p>`
            : nothing
      }`;
  }

  private async act(tool: "complete_task" | "skip_task", taskId: string): Promise<void> {
    if (await this.run((api) => api.call(tool, { task_id: taskId }))) this.changed();
  }

  private renderTask(task: Task): TemplateResult {
    const series = this.plan?.series.find((item) => item.id === task.series_id);
    const late = task.due === null ? undefined : `Due ${dayName(task.due, this.today)}`;
    const leader = this.plan?.series.find((item) => item.id === series?.after);
    const detail = [
      late,
      awayNote(this.away, task.id, this.today),
      task.note,
      series?.repeat,
      leader === undefined ? undefined : `after ${leader.text}`,
    ].filter((part) => part !== undefined && part !== null && part !== "");
    const kind = kindOf(task);
    const due = task.state === "open" && task.date <= this.today;
    return html`<li data-task=${task.id}>
      <div class="item ${task.state}">
        <span class="time">${task.time ?? ""}</span>
        <span class="dot ${kind}">${icon(KIND_ICONS[kind])}</span>
        <div class="body">
          <div class="name">
            ${task.text}
            ${
              series === undefined
                ? nothing
                : html`<ha-svg-icon class="repeat" .path=${REPEAT} title="Repeats"></ha-svg-icon>`
            }
            ${task.pinned ? html`<ha-svg-icon class="pinned" .path=${PIN} title="Pinned"></ha-svg-icon>` : nothing}
          </div>
          ${detail.length === 0 ? nothing : html`<div class="muted detail">${detail.join(" · ")}</div>`}
          ${task.state === "open" ? nothing : html`<span class="state">${STATES[task.state]}</span>`}
        </div>
        <div class="actions">
          ${
            due
              ? iconButton({
                  icon: CHECK,
                  label: "Done",
                  className: "complete",
                  disabled: this.busy,
                  onClick: () => void this.act("complete_task", task.id),
                })
              : nothing
          }
          <tk-menu .items=${this.menuItems(task, series)} ?disabled=${this.busy}></tk-menu>
        </div>
        ${this.historyPanel("tasks", task.id)}
      </div>
      ${this.formDialog({
        key: `edit:${task.id}`,
        className: "edit",
        heading: "Edit the task",
        fields: editFields(task, this.products, series !== undefined),
        values: series === undefined ? taskValues(task) : occurrenceValues(task, series),
        save: (values) => this.save("update_task", taskArgs(values, task.dose), task.id),
      })}
    </li>`;
  }

  private awayMenu(period: Away): MenuItem[] {
    return [
      {
        icon: PENCIL,
        label: "Edit",
        className: "edit",
        onClick: () => {
          this.openDialog(`away:${period.id}`);
        },
      },
      {
        icon: HISTORY,
        label: "History",
        className: "history",
        onClick: () => {
          this.toggleHistory("away", period.id);
        },
      },
      {
        icon: DELETE,
        label: "Remove",
        className: "remove",
        confirm: "Remove this away period? Its tasks go back where they were.",
        onClick: () => void this.save("set_away", { action: "remove", away_id: period.id }),
      },
    ];
  }

  private renderAway(period: Away): TemplateResult {
    const count = awayDays(period);
    const meta = [`${String(count)} ${count === 1 ? "day" : "days"}`, period.note].filter(
      (part) => part !== "",
    );
    return html`<div class="away-card" data-away=${period.id}>
      <span class="away-icon">${icon(SUITCASE)}</span>
      <div class="grow">
        <h3>${awayHeadline(period, this.today)}</h3>
        <span class="range">${awayRange(period, this.today)}</span>
        <span class="muted">${meta.join(" · ")}</span>
        <dl class="facts wide-only">
          <dt>Last day home</dt>
          <dd>${dayName(period.last_home, this.today)}</dd>
          <dt>First day back</dt>
          <dd>${dayName(period.first_back, this.today)}</dd>
          <dt>Tasks changed</dt>
          <dd>${period.tasks_changed.length}</dd>
        </dl>
        <span class="muted wide-only">${WHILE_AWAY}</span>
        ${this.historyPanel("away", period.id)}
      </div>
      <tk-menu .items=${this.awayMenu(period)} ?disabled=${this.busy}></tk-menu>
    </div>`;
  }

  /** The away form in its dialog: a new period, or the one being changed. */
  private awayDialog(): TemplateResult | typeof nothing {
    const key = this.dialog;
    if (key === undefined || (key !== "away" && !key.startsWith("away:"))) return nothing;
    const period = this.away.find((item) => key === `away:${item.id}`);
    const close = (): void => {
      this.dialog = undefined;
    };
    return html`<tk-dialog
      class="away"
      heading=${period === undefined ? "Add an away period" : "Change the away period"}
      @tk-dialog-closed=${close}
    >
      <tk-away-form
        .api=${this.api}
        .period=${period}
        .today=${this.today}
        @tk-cancel=${close}
        @tk-away-saved=${() => {
          close();
          void this.reload();
          this.changed();
        }}
      ></tk-away-form>
    </tk-dialog>`;
  }

  /**
   * The rows on the rail: every day this week, then the days with tasks, or only the picked day.
   * The days of an away period make one band, where its first day would be.
   */
  private railRows(plan: Plan): RailRow[] {
    if (this.day !== undefined) return [{ day: this.day }];
    const week = Array.from({ length: WEEK_DAYS }, (_, index) => addDays(this.today, index)).filter(
      (day) => day <= plan.end,
    );
    const days = [...new Set([...week, ...plan.tasks.map((task) => task.date)])].sort();
    const rows: RailRow[] = [];
    for (const day of days) {
      const away = awayOn(this.away, day);
      if (away === undefined) rows.push({ day });
      else if (!rows.some((row) => "away" in row && row.away.id === away.id)) rows.push({ away });
    }
    return rows;
  }

  private renderBand(plan: Plan, period: Away): TemplateResult {
    const inside = plan.tasks.filter(
      (task) => task.date >= period.start && task.date <= period.end,
    );
    return html`<li class="away-band hatched" data-away=${period.id}>
      ${icon(SUITCASE)}
      <div class="grow">
        <strong>Away, ${awayRange(period, this.today)}</strong>
        ${inside.map(
          (task) =>
            html`<span class="muted" data-task=${task.id}
              >${task.text} on ${dayName(task.date, this.today)} ${DONE[task.state]}</span
            >`,
        )}
      </div>
    </li>`;
  }

  private renderRail(plan: Plan): TemplateResult {
    return html`<ol class="rail">
        ${this.railRows(plan).map((row) => {
          if ("away" in row) return this.renderBand(plan, row.away);
          const day = row.day;
          const edge = edgeLabel(this.away, day);
          const dayTasks = plan.tasks
            .filter((task) => task.date === day)
            .sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
          return html`<li class="day${day === this.today ? " today" : ""}" data-day=${day}>
            <h3>
              ${dayTitle(day, this.today)}${
                edge === undefined ? nothing : html` <span class="edge">${edge}</span>`
              }
            </h3>
            <ul>
              ${
                dayTasks.length === 0
                  ? html`<li class="none muted">Nothing planned</li>`
                  : repeat(
                      dayTasks,
                      (task) => task.id,
                      (task) => this.renderTask(task),
                    )
              }
            </ul>
          </li>`;
        })}
      </ol>
      <p class="end muted">End of the plan · ${dayTitle(plan.end, this.today)}</p>`;
  }

  override render(): TemplateResult {
    const plan = this.plan;
    return html`
      <section>
        <div class="head">
          <div class="title">
            <h2>Plan</h2>
            ${plan === undefined ? nothing : html`<p class="muted">To ${dayTitle(plan.end, this.today)}</p>`}
          </div>
          <div class="actions">
            ${iconButton({
              icon: SUITCASE,
              label: "Add an away period",
              className: "add-away",
              disabled: this.busy,
              onClick: () => {
                this.openDialog("away");
              },
            })}
            ${iconButton({
              icon: PLUS,
              label: "Add a task",
              className: "add",
              disabled: this.busy,
              onClick: () => {
                this.addKind = "todo";
                this.openDialog("add");
              },
            })}
          </div>
        </div>
        ${this.renderError()}
        ${awayAhead(this.away, this.today).map((period) => this.renderAway(period))}
        ${this.awayDialog()}
        ${
          plan === undefined
            ? nothing
            : html`<tk-week
                .tasks=${plan.tasks}
                .start=${plan.start}
                .end=${plan.end}
                .today=${this.today}
                .picked=${this.day}
                .away=${this.away}
                @tk-week-change=${(event: CustomEvent<string>) => {
                  this.keepDayIn(event.detail);
                }}
                @tk-pick-task=${(event: CustomEvent<string>) => this.showTask(event.detail)}
                @tk-pick-day=${(event: CustomEvent<string>) => {
                  this.pickDay(event.detail);
                }}
              ></tk-week>`
        }
        ${
          this.day === undefined
            ? nothing
            : html`<p class="filter muted">
                Showing ${dayTitle(this.day, this.today)}
                ${textButton({
                  icon: CLOSE,
                  label: "Show all",
                  className: "show-all",
                  onClick: () => {
                    this.day = undefined;
                  },
                })}
              </p>`
        }
        ${
          plan === undefined
            ? nothing
            : plan.tasks.length === 0 && this.day === undefined
              ? html`<p class="muted">No tasks in the next four weeks</p>`
              : this.renderRail(plan)
        }
        ${this.formDialog({
          key: "add",
          className: "add",
          heading: "Add a task",
          above: this.kindChoice(),
          fields: addFields(this.addKind, this.products),
          submitLabel: "Add",
          submitIcon: PLUS,
          save: (values) => this.save("add_task", taskArgs(values, null)),
        })}
      </section>
      ${
        plan === undefined
          ? nothing
          : html`<section id="reminders">
              <h2>Reminders</h2>
              ${facts(REMINDER_FIELDS, plan.reminders)}
              ${this.historyDetails("settings", "reminders")}
            </section>`
      }
    `;
  }
}

/** An occurrence's fields with its repeating task's repeat, changed for this one unless the scope says future. */
function occurrenceValues(task: Task, series: Series): Values {
  return {
    ...taskValues(task),
    scope: "this",
    every_days: series.every_days,
    weekdays: series.weekdays,
    until: series.until,
  };
}

customElements.define("tk-plan", TkPlan);
