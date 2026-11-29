import { mdiCheckboxMarkedCircleOutline } from "@mdi/js";
import { css, html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { TankkeeperApi } from "../api";
import { TkView, shared } from "../base";
import {
  CHECK,
  CLOSE,
  DELETE,
  DELETE_LATER,
  DOSE,
  HISTORY,
  PENCIL,
  PLUS,
  SKIP,
  TEST,
  icon,
  iconButton,
  textButton,
} from "../buttons";
import { addDays, dayTitle, isoDate } from "../format";
import { facts } from "../settings";
import "../tk-history";
import "../tk-menu";
import type { MenuItem } from "../tk-menu";
import { REPEAT, kindOf } from "../tk-week";
import type { Field, Plan, Series, Task, Values } from "../types";

export const PLAN_DAYS = 28;
/** The days from today that show on the rail even with nothing planned. */
const WEEK_DAYS = 7;

const KIND_ICONS = { test: TEST, dose: DOSE, task: mdiCheckboxMarkedCircleOutline };
const STATES: Record<Task["state"], string> = { open: "", complete: "Done", skip: "Skipped" };

const TASK_DETAILS: Field[] = [
  { name: "text", label: "Task", type: "text" },
  { name: "date", label: "Date", type: "date" },
  { name: "slot", label: "Slot", type: "select", options: ["task", "dose"] },
];
const NOTE: Field = { name: "note", label: "Note", type: "text" };
const REPEAT_FIELDS: Field[] = [
  { name: "every_days", label: "Repeat every N days", type: "number", step: "1" },
  { name: "weekdays", label: "Or repeat weekly on", type: "weekdays" },
  { name: "until", label: "Repeat until", type: "date" },
];
const TASK_FIELDS: Field[] = [...TASK_DETAILS, NOTE, ...REPEAT_FIELDS];
const EDIT_FIELDS: Field[] = [
  ...TASK_DETAILS,
  { name: "state", label: "State", type: "select", options: ["open", "complete", "skip"] },
  NOTE,
];
const OCCURRENCE_FIELDS: Field[] = [
  ...EDIT_FIELDS,
  {
    name: "scope",
    label: "Apply to (the repeat changes only for this and later ones)",
    type: "select",
    options: ["this", "future"],
    required: true,
  },
  ...REPEAT_FIELDS,
];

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
 * The reminder settings show read-only.
 */
export class TkPlan extends TkView {
  static override properties = {
    ...TkView.properties,
    plan: { state: true },
    today: { state: true },
    day: { state: true },
  };

  static override styles = [
    shared,
    css`
      .title p {
        margin: 2px 0 0;
      }
      ol.rail {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li.day {
        position: relative;
        border: none;
        padding: 0;
      }
      .day::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: calc(48px + var(--tk-space-3, 12px) + 17px);
        width: 2px;
        background: var(--divider-color);
      }
      .day h3 {
        position: relative;
        margin: 0;
        padding: var(--tk-space-3, 12px) 0 var(--tk-space-2, 8px)
          calc(48px + 36px + 2 * var(--tk-space-3, 12px));
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
        font-weight: 600;
      }
      .day.today h3 {
        color: var(--tk-accent-text, var(--primary-color));
      }
      .day li {
        border: none;
        padding: 0;
      }
      .item {
        position: relative;
        display: grid;
        grid-template-columns: 48px 36px minmax(0, 1fr) auto;
        column-gap: var(--tk-space-3, 12px);
        align-items: start;
        padding-bottom: var(--tk-space-3, 12px);
      }
      .item .time {
        padding-top: 9px;
        text-align: right;
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
        font-variant-numeric: tabular-nums;
      }
      .dot {
        box-sizing: border-box;
        width: 36px;
        height: 36px;
        border-radius: 999px;
        border: 2px solid var(--divider-color);
        background: var(--ha-card-background, var(--card-background-color, #fff));
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .dot.dose {
        color: var(--tk-accent-text, var(--primary-color));
      }
      .dot.test {
        color: var(--tk-watch, var(--warning-color));
      }
      .dot.task {
        color: var(--secondary-text-color);
      }
      .today .item.open .dot {
        border-color: var(--tk-accent, var(--primary-color));
      }
      .dot svg.icon {
        width: 20px;
        height: 20px;
      }
      .body {
        min-width: 0;
        padding-top: 6px;
      }
      .name {
        font: var(--tk-type-body, 400 16px / 1.5 sans-serif);
        overflow-wrap: anywhere;
      }
      .item.complete .name,
      .item.skip .name {
        color: var(--secondary-text-color);
      }
      .item.skip .name {
        text-decoration: line-through;
      }
      .name ha-svg-icon.repeat {
        --mdc-icon-size: 16px;
        color: var(--secondary-text-color);
        vertical-align: -2px;
      }
      .state {
        display: inline-block;
        margin-top: 2px;
        padding: 0 var(--tk-space-2, 8px);
        border-radius: 999px;
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
        color: var(--tk-ok, var(--success-color));
        background: var(--tk-ok-tint, transparent);
      }
      .item.skip .state {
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
    `,
  ];

  declare plan: Plan | undefined;
  declare today: string;
  declare day: string | undefined;

  constructor() {
    super();
    this.plan = undefined;
    this.today = "";
    this.day = undefined;
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const start = isoDate(new Date(), api.timeZone);
    const plan = await api.call<Plan>("get_plan", { start, end: addDays(start, PLAN_DAYS - 1) });
    return () => {
      this.plan = plan;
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

  private async act(tool: "complete_task" | "skip_task", taskId: string): Promise<void> {
    if (await this.run((api) => api.call(tool, { task_id: taskId }))) this.changed();
  }

  private renderTask(task: Task): TemplateResult {
    const series = this.plan?.series.find((item) => item.id === task.series_id);
    const detail = [task.note, series?.repeat].filter(
      (part) => part !== undefined && part !== null && part !== "",
    );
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
        fields: series === undefined ? EDIT_FIELDS : OCCURRENCE_FIELDS,
        values: series === undefined ? task : occurrenceValues(task, series),
        save: (values) => this.save("update_task", values, task.id),
      })}
    </li>`;
  }

  /** The days on the rail: every day this week, then the days with tasks, or only the picked day. */
  private railDays(plan: Plan): string[] {
    if (this.day !== undefined) return [this.day];
    const week = Array.from({ length: WEEK_DAYS }, (_, index) => addDays(this.today, index)).filter(
      (day) => day <= plan.end,
    );
    return [...new Set([...week, ...plan.tasks.map((task) => task.date)])].sort();
  }

  private renderRail(plan: Plan): TemplateResult {
    return html`<ol class="rail">
        ${this.railDays(plan).map((day) => {
          const dayTasks = plan.tasks
            .filter((task) => task.date === day)
            .sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
          return html`<li class="day${day === this.today ? " today" : ""}" data-day=${day}>
            <h3>${dayTitle(day, this.today)}</h3>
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
          ${iconButton({
            icon: PLUS,
            label: "Add a task",
            className: "add",
            disabled: this.busy,
            onClick: () => {
              this.openDialog("add");
            },
          })}
        </div>
        ${this.renderError()}
        ${
          plan === undefined
            ? nothing
            : html`<tk-week
                .tasks=${plan.tasks}
                .start=${plan.start}
                .end=${plan.end}
                .today=${this.today}
                .picked=${this.day}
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
          fields: TASK_FIELDS,
          submitLabel: "Add",
          submitIcon: PLUS,
          save: (values) => this.save("add_task", values),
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
    ...task,
    scope: "this",
    every_days: series.every_days,
    weekdays: series.weekdays,
    until: series.until,
  };
}

customElements.define("tk-plan", TkPlan);
