import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { errorMessage, type TankkeeperApi } from "./api";
import {
  REVIEW_HEADINGS,
  SUITCASE,
  awayDays,
  awayExtras,
  awayRange,
  reviewRows,
  type ReviewKind,
  type ReviewRow,
} from "./away";
import {
  BACK,
  CLOSE,
  OPEN,
  PLUS,
  SAVE,
  buttonStyles,
  icon,
  iconButton,
  textButton,
} from "./buttons";
import { addDays, dayName } from "./format";
import type { Away, AwayPreview, Values } from "./types";

/** Fired as tk-away-saved once the period is saved. */
export const AWAY_SAVED = "tk-away-saved";

const KINDS: ReviewKind[] = ["moved", "skipped", "added", "removed", "restored"];

/**
 * Add or change an away period in two steps. The first asks for the days, a note, and the tasks before going
 * and after coming back. The second shows each task that would change, from a preview; Save stores it.
 */
export class TkAwayForm extends LitElement {
  static override properties = {
    api: { attribute: false },
    period: { attribute: false },
    today: { attribute: false },
    start: { state: true },
    end: { state: true },
    note: { state: true },
    prep: { state: true },
    catchUp: { state: true },
    preview: { state: true },
    busy: { state: true },
    error: { state: true },
  };

  declare api: TankkeeperApi | undefined;
  /** The period to change, or undefined to add one. */
  declare period: Away | undefined;
  declare today: string;
  declare start: string;
  declare end: string;
  declare note: string;
  declare prep: string[];
  declare catchUp: string[];
  /** What saving would change. Set on the second step. */
  declare preview: AwayPreview | undefined;
  declare busy: boolean;
  declare error: string;

  constructor() {
    super();
    this.api = undefined;
    this.period = undefined;
    this.today = "";
    this.start = "";
    this.end = "";
    this.note = "";
    this.prep = [];
    this.catchUp = [];
    this.preview = undefined;
    this.busy = false;
    this.error = "";
  }

  static override styles = [
    buttonStyles,
    css`
      :host,
      form {
        display: grid;
        gap: var(--tk-space-4, 16px);
        color: var(--primary-text-color);
      }
      p {
        margin: 0;
      }
      .step,
      .muted {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
      }
      h3 {
        margin: 0;
        font: var(--tk-type-section, 600 20px / 1.3 sans-serif);
      }
      .dates {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--tk-space-3, 12px);
      }
      label,
      .label {
        display: grid;
        gap: var(--tk-space-1, 4px);
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
      }
      input {
        font: inherit;
        font-weight: 400;
        padding: 8px;
        color: var(--primary-text-color);
        background: var(--input-fill-color, var(--secondary-background-color));
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
        box-sizing: border-box;
        width: 100%;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0 var(--tk-space-3, 12px);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
      }
      li {
        display: flex;
        align-items: center;
        gap: var(--tk-space-3, 12px);
        min-height: 40px;
        border-bottom: 1px solid var(--divider-color);
      }
      li:last-child {
        border-bottom: none;
      }
      li .text {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      li input {
        border: none;
        background: none;
        padding: 8px 0;
      }
      .arrow {
        width: 16px;
        height: 16px;
        color: var(--secondary-text-color);
      }
      .to {
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
      }
      .info {
        display: flex;
        gap: var(--tk-space-3, 12px);
        padding: var(--tk-space-3, 12px);
        border-radius: var(--tk-radius-control, 8px);
        background: var(--secondary-background-color, #f5f5f5);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
      }
      .buttons {
        display: flex;
        justify-content: flex-end;
        gap: var(--tk-space-2, 8px);
      }
      button {
        font: var(--tk-type-label, inherit);
        min-height: 36px;
        padding: 0 var(--tk-space-4, 16px);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
        color: var(--primary-text-color);
        background: none;
        cursor: pointer;
      }
      button.primary {
        color: var(--tk-on-accent, #fff);
        background: var(--tk-accent-text, var(--primary-color));
        border-color: var(--tk-accent-text, var(--primary-color));
      }
      button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .error {
        color: var(--error-color);
        margin: 0;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    const period = this.period;
    if (period === undefined) return;
    const { prep, catchUp } = awayExtras(period);
    this.start = period.start;
    this.end = period.end;
    this.note = period.note;
    this.prep = prep;
    this.catchUp = catchUp;
  }

  private args(preview: boolean): Values {
    return {
      action: this.period === undefined ? "add" : "update",
      ...(this.period === undefined ? {} : { away_id: this.period.id }),
      start: this.start,
      end: this.end,
      note: this.note,
      prep: this.prep,
      catch_up: this.catchUp,
      ...(preview ? { preview: true } : {}),
    };
  }

  private async send(preview: boolean): Promise<void> {
    const api = this.api;
    if (api === undefined) return;
    this.busy = true;
    try {
      const result = await api.call<AwayPreview>("set_away", this.args(preview));
      this.error = "";
      if (preview) {
        this.preview = result;
      } else {
        this.dispatchEvent(new CustomEvent(AWAY_SAVED, { bubbles: true, composed: true }));
      }
    } catch (error: unknown) {
      this.error = errorMessage(error);
    } finally {
      this.busy = false;
    }
  }

  private next(event: SubmitEvent): void {
    event.preventDefault();
    void this.send(true);
  }

  private cancel(): void {
    this.dispatchEvent(new CustomEvent("tk-cancel", { bubbles: true, composed: true }));
  }

  /** A list of task texts, each with a remove button, and a field to add another. */
  private tasks(
    name: string,
    label: string,
    hint: string,
    items: string[],
    set: (items: string[]) => void,
  ): TemplateResult {
    const add = (input: HTMLInputElement): void => {
      const text = input.value.trim();
      if (text === "") return;
      set([...items, text]);
      input.value = "";
    };
    return html`<div class="label ${name}">
      <div>
        ${label}
        <div class="muted">${hint}</div>
      </div>
      <ul>
        ${items.map(
          (item, index) =>
            html`<li>
              <span class="text">${item}</span>
              ${iconButton({
                icon: CLOSE,
                label: `Remove ${item}`,
                className: "remove",
                onClick: () => {
                  set(items.filter((_, other) => other !== index));
                },
              })}
            </li>`,
        )}
        <li>
          <input
            class="new"
            aria-label=${`Add a task: ${label}`}
            placeholder="Add a task"
            @keydown=${(event: KeyboardEvent) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              add(event.target as HTMLInputElement);
            }}
          />
          ${iconButton({
            icon: PLUS,
            label: "Add",
            className: "add",
            onClick: () => {
              const input = this.renderRoot.querySelector<HTMLInputElement>(`.${name} input.new`);
              if (input !== null) add(input);
            },
          })}
        </li>
      </ul>
    </div>`;
  }

  private renderDays(): TemplateResult {
    const lastHome = addDays(this.start, -1);
    const firstBack = addDays(this.end, 1);
    const count = awayDays({ start: this.start, end: this.end });
    return html`<form
      @submit=${(event: SubmitEvent) => {
        this.next(event);
      }}
    >
      <div class="step">Step 1 of 2</div>
      <div class="dates">
        <label
          >First day away
          <input
            name="start"
            type="date"
            required
            .value=${this.start}
            @input=${(event: Event) => {
              this.start = (event.target as HTMLInputElement).value;
            }}
        /></label>
        <label
          >Last day away
          <input
            name="end"
            type="date"
            required
            min=${this.start}
            .value=${this.end}
            @input=${(event: Event) => {
              this.end = (event.target as HTMLInputElement).value;
            }}
        /></label>
      </div>
      ${
        this.start === "" || this.end === "" || this.end < this.start
          ? nothing
          : html`<p class="derived">
              ${count} ${count === 1 ? "day" : "days"}. Last day home
              ${dayName(lastHome, this.today)}, back ${dayName(firstBack, this.today)}.
            </p>`
      }
      <label
        >Note
        <input
          name="note"
          placeholder="Such as who visits, if anyone"
          .value=${this.note}
          @input=${(event: Event) => {
            this.note = (event.target as HTMLInputElement).value;
          }}
      /></label>
      ${this.tasks("prep", "Before you go", "Tasks for the last day home", this.prep, (items) => {
        this.prep = items;
      })}
      ${this.tasks(
        "catch-up",
        "When you are back",
        "Tasks for the first day back",
        this.catchUp,
        (items) => {
          this.catchUp = items;
        },
      )}
      <p class="muted">
        The next step shows each task that moves. Doses go to the nearer day at the normal amount,
        other tasks to the first day back, and tests are skipped.
      </p>
      ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
      <div class="buttons">
        <button
          type="button"
          class="cancel"
          @click=${() => {
            this.cancel();
          }}
        >
          Cancel
        </button>
        ${textButton({
          icon: OPEN,
          label: "Next",
          className: "next",
          primary: true,
          type: "submit",
          disabled: this.busy,
        })}
      </div>
    </form>`;
  }

  private row(row: ReviewRow): TemplateResult {
    const day = (value: string | null): string =>
      value === null ? "" : dayName(value, this.today);
    if (row.kind === "moved") {
      return html`<li>
        <span class="text">${row.text}</span><span class="muted">${day(row.from)}</span>
        <svg class="arrow icon" viewBox="0 0 24 24" aria-label="to"><path d=${OPEN}></path></svg>
        <span class="to">${day(row.to)}</span>
      </li>`;
    }
    return html`<li>
      <span class="text">${row.text}</span><span class="to">${day(row.to ?? row.from)}</span>
    </li>`;
  }

  private renderReview(preview: AwayPreview): TemplateResult {
    const rows = reviewRows(preview.changes);
    return html`<div class="step">Step 2 of 2</div>
      <div>
        <h3>Away ${awayRange({ start: this.start, end: this.end }, this.today)}</h3>
        <p class="summary">
          ${
            rows.length === 0
              ? "No tasks change."
              : `${String(rows.length)} ${rows.length === 1 ? "task changes" : "tasks change"}.`
          }
          Nothing is saved until you press Save.
        </p>
      </div>
      ${KINDS.map((kind) => {
        const some = rows.filter((row) => row.kind === kind);
        if (some.length === 0) return nothing;
        return html`<div class="label ${kind}">
          ${REVIEW_HEADINGS[kind]}
          <ul>
            ${some.map((row) => this.row(row))}
          </ul>
        </div>`;
      })}
      <div class="info">
        ${icon(SUITCASE)}
        <span
          >While away there are no reminders and no feeding. The Light problem alert stays on, and a
          report goes to your status devices at 20:05. Removing the period puts these tasks
          back.</span
        >
      </div>
      ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
      <div class="buttons">
        ${textButton({
          icon: BACK,
          label: "Back",
          className: "back",
          onClick: () => {
            this.preview = undefined;
          },
        })}
        ${textButton({
          icon: SAVE,
          label: "Save",
          className: "save",
          primary: true,
          disabled: this.busy,
          onClick: () => void this.send(false),
        })}
      </div>`;
  }

  override render(): TemplateResult {
    return this.preview === undefined ? this.renderDays() : this.renderReview(this.preview);
  }
}

customElements.define("tk-away-form", TkAwayForm);
