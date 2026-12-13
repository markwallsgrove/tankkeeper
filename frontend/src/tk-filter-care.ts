import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { SAVE, buttonStyles, textButton } from "./buttons";
import {
  FLOWS,
  careArgs,
  careJobs,
  carePresets,
  dueKeys,
  type CareJob,
  type CareJobs,
} from "./filters";
import type { TankFilter, Values } from "./types";

/** Fired with record_filter_check's arguments when the form is saved. */
const SAVE_EVENT = "tk-save";

function capitalised(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function sameKeys(left: readonly string[], right: ReadonlySet<string>): boolean {
  return left.length === right.size && left.every((key) => right.has(key));
}

/**
 * The filter care form: quick picks, a box for each job with when it is due, the flow at the outlet
 * and notes. It opens with the jobs that are due ticked, and fires tk-save with record_filter_check's arguments.
 */
export class TkFilterCare extends LitElement {
  static override properties = {
    filter: { attribute: false },
    tasks: { attribute: false },
    busy: { type: Boolean },
    error: { attribute: false },
    ticked: { state: true },
    flow: { state: true },
    notes: { state: true },
  };

  declare filter: TankFilter | undefined;
  /** The texts of the tasks that saving completes. */
  declare tasks: readonly string[];
  declare busy: boolean;
  declare error: string;
  declare ticked: ReadonlySet<string>;
  declare flow: string | null;
  declare notes: string;

  constructor() {
    super();
    this.filter = undefined;
    this.tasks = [];
    this.busy = false;
    this.error = "";
    this.ticked = new Set();
    this.flow = null;
    this.notes = "";
  }

  static override styles = [
    buttonStyles,
    css`
      :host {
        display: grid;
        gap: var(--tk-space-5, 24px);
        color: var(--primary-text-color);
      }
      .muted {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
      }
      p {
        margin: 0;
      }
      .group {
        display: grid;
        gap: var(--tk-space-2, 8px);
      }
      .heading,
      legend {
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
        color: var(--secondary-text-color);
      }
      fieldset {
        display: grid;
        margin: 0;
        padding: 0;
        border: none;
      }
      legend {
        padding: 0 0 var(--tk-space-1, 4px);
      }
      .presets {
        display: flex;
        flex-wrap: wrap;
        gap: var(--tk-space-2, 8px);
      }
      button {
        font: var(--tk-type-label, inherit);
        min-height: 44px;
        padding: 0 var(--tk-space-4, 16px);
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
        color: var(--primary-text-color);
        background: var(--card-background-color, #fff);
        cursor: pointer;
      }
      button:focus-visible {
        outline: 2px solid var(--tk-accent, var(--primary-color));
        outline-offset: 2px;
      }
      .presets button {
        border-radius: 999px;
      }
      button[aria-pressed="true"] {
        color: var(--tk-accent-text, var(--primary-color));
        background: var(--tk-accent-tint, transparent);
        border-color: var(--tk-accent, var(--primary-color));
      }
      label.job {
        display: flex;
        align-items: center;
        gap: var(--tk-space-3, 12px);
        min-height: 48px;
      }
      label.job input {
        width: 22px;
        height: 22px;
        margin: 0;
        flex: none;
        accent-color: var(--tk-accent, var(--primary-color));
      }
      label.job .name {
        flex: 1;
        display: grid;
      }
      label.job.held {
        color: var(--secondary-text-color);
      }
      .chip {
        padding: 2px var(--tk-space-2, 8px);
        border-radius: 999px;
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
        color: var(--secondary-text-color);
        white-space: nowrap;
      }
      .chip.due {
        color: var(--tk-watch);
        background: var(--tk-watch-tint);
      }
      .chip.late {
        color: var(--tk-act);
        background: var(--tk-act-tint);
      }
      summary {
        cursor: pointer;
        min-height: 44px;
        display: flex;
        align-items: center;
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
        color: var(--secondary-text-color);
      }
      .flows {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--tk-space-2, 8px);
      }
      textarea {
        font: inherit;
        padding: var(--tk-space-2, 8px);
        color: var(--primary-text-color);
        background: var(--input-fill-color, var(--secondary-background-color));
        border: 1px solid var(--divider-color);
        border-radius: var(--tk-radius-control, 8px);
        box-sizing: border-box;
        width: 100%;
      }
      .footer {
        display: grid;
        gap: var(--tk-space-2, 8px);
      }
      button.save {
        justify-content: center;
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
      }
    `,
  ];

  protected override willUpdate(changed: PropertyValues): void {
    if (!changed.has("filter") || this.filter === undefined) return;
    const jobs = careJobs(this.filter);
    const before = changed.get("filter") as TankFilter | undefined;
    if (before?.id !== this.filter.id) {
      this.ticked = new Set(dueKeys(jobs));
      return;
    }
    // A reload hands in a new copy of the same filter: keep the ticks of the jobs it can still take.
    const open = new Set(
      [...jobs.filter, ...jobs.fittings, ...jobs.media, ...jobs.unscheduled]
        .filter((job) => job.due !== "held")
        .map((job) => job.key),
    );
    this.ticked = new Set([...this.ticked].filter((key) => open.has(key)));
  }

  private toggle(key: string, on: boolean): void {
    const ticked = new Set(this.ticked);
    if (on) ticked.add(key);
    else ticked.delete(key);
    this.ticked = ticked;
  }

  private job(job: CareJob): TemplateResult {
    const held = job.due === "held";
    return html`<label class="job ${held ? "held" : ""}" data-job=${job.key}>
      <input
        type="checkbox"
        ?disabled=${held}
        .checked=${this.ticked.has(job.key)}
        @change=${(event: Event) => {
          this.toggle(job.key, (event.target as HTMLInputElement).checked);
        }}
      />
      <span class="name"
        >${job.label}${held ? html`<span class="muted">Leave alone while the tank cycles</span>` : nothing}</span
      >
      ${job.when === "" ? nothing : html`<span class="chip ${job.due}">${job.when}</span>`}
    </label>`;
  }

  private jobs(jobs: CareJobs): TemplateResult {
    return html`${
      jobs.filter.length === 0
        ? nothing
        : html`<fieldset class="filter-jobs">
            <legend>The filter</legend>
            ${jobs.filter.map((job) => this.job(job))}
          </fieldset>`
    }
    ${
      jobs.fittings.length === 0
        ? nothing
        : html`<fieldset class="fitting-jobs">
            <legend>Fittings</legend>
            ${jobs.fittings.map((job) => this.job(job))}
          </fieldset>`
    }
    ${
      jobs.media.length === 0
        ? nothing
        : html`<fieldset class="media-jobs">
            <legend>Media, in flow order</legend>
            ${jobs.media.map((job) => this.job(job))}
          </fieldset>`
    }
    ${
      jobs.unscheduled.length === 0
        ? nothing
        : html`<details
            class="unscheduled"
            ?open=${jobs.unscheduled.some((job) => this.ticked.has(job.key))}
          >
            <summary>Jobs with no schedule</summary>
            <fieldset>${jobs.unscheduled.map((job) => this.job(job))}</fieldset>
          </details>`
    }`;
  }

  private footer(): string {
    const count = this.ticked.size;
    const parts = [
      count === 0 ? "" : `${String(count)} ${count === 1 ? "job" : "jobs"}`,
      this.flow === null ? "" : `flow ${this.flow}`,
      this.tasks.length === 0
        ? ""
        : `completes ${this.tasks.map((task) => `"${task}"`).join(", ")}`,
    ];
    const text = parts.filter((part) => part !== "").join(" · ");
    return text === "" ? "Tick what you did or pick the flow" : text;
  }

  override render(): TemplateResult | typeof nothing {
    const filter = this.filter;
    if (filter === undefined) return nothing;
    const jobs = careJobs(filter);
    const empty = this.ticked.size === 0 && this.flow === null;
    return html`<p class="muted">${filter.name}</p>
      <div class="group">
        <span class="heading">Quick pick</span>
        <div class="presets">
          ${carePresets(jobs).map(
            (preset) =>
              html`<button
                type="button"
                class="preset"
                aria-pressed=${String(sameKeys(preset.keys, this.ticked))}
                @click=${() => {
                  this.ticked = new Set(preset.keys);
                }}
              >
                ${preset.label}
              </button>`,
          )}
        </div>
      </div>
      ${this.jobs(jobs)}
      <div class="group" role="group" aria-labelledby="flow-heading">
        <span class="heading" id="flow-heading">Flow at the outlet</span>
        <div class="flows">
          ${FLOWS.map(
            (flow) =>
              html`<button
                type="button"
                class="flow"
                data-flow=${flow}
                aria-pressed=${String(this.flow === flow)}
                @click=${() => {
                  this.flow = this.flow === flow ? null : flow;
                }}
              >
                ${capitalised(flow)}
              </button>`,
          )}
        </div>
      </div>
      <label class="group"
        ><span class="heading">Notes</span
        ><textarea
          rows="2"
          .value=${this.notes}
          @input=${(event: Event) => {
            this.notes = (event.target as HTMLTextAreaElement).value;
          }}
        ></textarea>
      </label>
      <div class="footer">
        ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
        <span class="muted summary">${this.footer()}</span>
        ${textButton({
          icon: SAVE,
          label: "Save",
          className: "save",
          disabled: this.busy || empty,
          onClick: () => {
            const args: Values = careArgs(filter, [...this.ticked], this.flow, this.notes);
            this.dispatchEvent(new CustomEvent<Values>(SAVE_EVENT, { detail: args }));
          },
        })}
      </div>`;
  }
}

customElements.define("tk-filter-care", TkFilterCare);
