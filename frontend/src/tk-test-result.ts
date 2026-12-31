import { css, html, nothing, type TemplateResult } from "lit";
import type { TankkeeperApi } from "./api";
import { TkView, shared } from "./base";
import { CHECK, CLOSE, UNDO, textButton } from "./buttons";
import { TkDialog } from "./tk-dialog";
import { LEVELS, renderCheckInPanel, statusCardStyles } from "./status-card";
import {
  POLL_MS,
  changeState,
  changesOf,
  polled,
  reviewOf,
  reviewText,
  startState,
  type Decision,
  type ResultState,
  type ReviewFound,
} from "./test-result";
import type { ClaudeSettings, LogEntry, Proposal, RecordedTest, Review } from "./types";

/** How many reviews, tests and proposals to look through for the ones of this test. */
const REVIEWS_SEARCHED = 10;
const TESTS_SEARCHED = 20;
const PROPOSALS_SEARCHED = 50;

const NOT_TANK =
  "This test does not change the tank's status: it is a tap test, or older than the newest tank test.";
const WAITING = "Claude is reviewing this test…";
const LATE =
  "Claude's review is taking longer than usual. It will show on this test in the log when it is ready.";
const OFF = "Tests do not start a review. Turn them on in Claude's settings to get one here.";
const NO_CHANGES = "No changes to your plan: it stays as it is.";

const DONE_TEXT: Record<"kept" | "undone" | "rejected", string> = {
  kept: "Kept",
  undone: "Undone",
  rejected: "Rejected",
};

/**
 * What a test just recorded means: the rules' result straight away, then Claude's review once it is ready,
 * with the plan changes it made to apply, reject, keep or undo.
 */
export class TkTestResult extends TkView {
  static override properties = {
    ...TkView.properties,
    recorded: { attribute: false },
    pollMs: { type: Number },
    result: { state: true },
    decisions: { state: true },
  };

  static override styles = [
    shared,
    statusCardStyles,
    css`
      #status {
        margin-bottom: var(--tk-space-4, 16px);
        padding: var(--tk-space-4, 16px);
      }
      h3 {
        margin: var(--tk-space-4, 16px) 0 var(--tk-space-2, 8px);
        font: var(--tk-type-label, 500 14px / 1.4 sans-serif);
        font-weight: 600;
      }
      .claude p {
        margin: 0;
        white-space: pre-line;
      }
      .waiting {
        display: flex;
        align-items: center;
        gap: var(--tk-space-2, 8px);
        color: var(--secondary-text-color);
      }
      .spinner {
        width: 16px;
        height: 16px;
        flex: none;
        border: 2px solid var(--divider-color);
        border-top-color: var(--tk-accent, var(--primary-color));
        border-radius: 50%;
        animation: spin 0.9s linear infinite;
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spinner {
          animation: none;
        }
      }
      ul.changes {
        display: grid;
        gap: var(--tk-space-2, 8px);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      ul.changes li {
        padding: var(--tk-space-3, 12px);
        border: 1px solid var(--divider-color);
        border-radius: 12px;
      }
      .summary {
        font-weight: 500;
      }
      .reason,
      .done {
        color: var(--secondary-text-color);
        font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
      }
      ul.changes .actions {
        margin-top: var(--tk-space-2, 8px);
      }
      .close {
        justify-content: flex-end;
        margin-top: var(--tk-space-5, 20px);
      }
    `,
  ];

  declare recorded: RecordedTest | undefined;
  /** How often to ask whether the review is ready. */
  declare pollMs: number;
  declare result: ResultState | undefined;
  /** What the owner did here with the changes that applied themselves, by proposal id. */
  declare decisions: ReadonlyMap<string, Decision>;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super();
    this.recorded = undefined;
    this.pollMs = POLL_MS;
    this.result = undefined;
    this.decisions = new Map();
    this.timer = undefined;
  }

  protected override reloadOn(): string[] {
    return ["api", "recorded"];
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopPolling();
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const recorded = this.recorded;
    if (recorded === undefined) return () => undefined;
    const start =
      this.result ?? startState(await api.call<ClaudeSettings>("get_claude"), Date.now());
    const found = start.kind === "off" ? undefined : await this.find(api, recorded.record_id);
    return () => {
      this.result = polled(start, found, Date.now());
    };
  }

  /** Load, then ask again later while the review is to come: after a failed request too. */
  override async reload(): Promise<void> {
    await super.reload();
    this.poll();
  }

  /** Claude's review of the test with its write-up and plan changes, or undefined while it is not ready. */
  private async find(api: TankkeeperApi, testId: string): Promise<ReviewFound | undefined> {
    const { reviews } = await api.call<{ reviews: Review[] }>("get_reviews", {
      limit: REVIEWS_SEARCHED,
    });
    const review = reviewOf(reviews, testId);
    if (review === undefined) return undefined;
    const [log, proposals] = await Promise.all([
      api.call<{ entries: LogEntry[] }>("get_log", { kind: "test", limit: TESTS_SEARCHED }),
      api.call<{ proposals: Proposal[] }>("list_proposals", {
        state: "all",
        limit: PROPOSALS_SEARCHED,
      }),
    ]);
    const writeUp = log.entries.find((entry) => entry.id === testId)?.review ?? null;
    return { review, writeUp, changes: changesOf(review, proposals.proposals) };
  }

  /** Ask again after a while, while the review is still to come. */
  private poll(): void {
    this.stopPolling();
    const waiting = this.result === undefined || this.result.kind === "waiting";
    if (!waiting || !this.isConnected) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.reload();
    }, this.pollMs);
  }

  private stopPolling(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private decide(proposal: Proposal, decision: Decision): void {
    this.decisions = new Map([...this.decisions, [proposal.proposal_id, decision]]);
  }

  private async act(action: (api: TankkeeperApi) => Promise<unknown>): Promise<boolean> {
    const done = await this.run(action);
    if (done) this.changed();
    return done;
  }

  private async undo(proposal: Proposal, historyId: string): Promise<void> {
    if (await this.act((api) => api.call("undo_change", { history_id: historyId })))
      this.decide(proposal, "undone");
  }

  private close(): void {
    const dialog = this.closest("tk-dialog");
    if (dialog instanceof TkDialog) dialog.close();
  }

  private renderRules(recorded: RecordedTest): TemplateResult {
    const level = recorded.status.status;
    return html`<div id="status" class=${level ?? ""}>
      <div class="panels">
        ${
          recorded.check_in === null
            ? html`<div class="panel">
                <p class="eyebrow">${level === null ? "Not checked yet" : LEVELS[level]}</p>
                <p class="lead">${NOT_TANK}</p>
              </div>`
            : renderCheckInPanel(recorded.check_in, recorded.status.rules)
        }
      </div>
    </div>`;
  }

  private renderClaude(result: ResultState): TemplateResult {
    let body: TemplateResult;
    if (result.kind === "waiting") {
      body = html`<p class="waiting" role="status"><span class="spinner"></span>${WAITING}</p>`;
    } else if (result.kind === "ready") {
      const { text, said } = reviewText(result);
      body = html`<p class=${said ? "" : "muted"}>${text}</p>`;
    } else {
      body = html`<p class="muted">${result.kind === "late" ? LATE : OFF}</p>`;
    }
    return html`<section class="claude">
      <h3>Claude's review</h3>
      ${body}
    </section>`;
  }

  private renderChange(proposal: Proposal): TemplateResult {
    const state = changeState(proposal, this.decisions.get(proposal.proposal_id));
    const historyId = proposal.history_id;
    let actions: TemplateResult;
    if (state === "proposed") {
      actions = html`<div class="actions">
        ${textButton({
          icon: CHECK,
          label: "Apply",
          className: "apply",
          primary: true,
          disabled: this.busy,
          onClick: () => void this.act((api) => api.accept(proposal.proposal_id)),
        })}
        ${textButton({
          icon: CLOSE,
          label: "Reject",
          className: "reject",
          disabled: this.busy,
          onClick: () => void this.act((api) => api.reject(proposal.proposal_id)),
        })}
      </div>`;
    } else if (state === "applied") {
      actions = html`<div class="actions">
        ${textButton({
          icon: CHECK,
          label: "Keep",
          className: "keep",
          disabled: this.busy,
          onClick: () => {
            this.decide(proposal, "kept");
          },
        })}
        ${
          historyId === undefined
            ? nothing
            : textButton({
                icon: UNDO,
                label: "Undo",
                className: "undo",
                disabled: this.busy,
                onClick: () => void this.undo(proposal, historyId),
              })
        }
      </div>`;
    } else {
      actions = html`<p class="done">${state === "closed" ? proposal.state : DONE_TEXT[state]}</p>`;
    }
    const note = state === "applied" ? "Applied by the review. " : "";
    return html`<li data-change=${proposal.proposal_id}>
      <div class="summary">${proposal.summary}</div>
      <div class="reason">${note}${proposal.reason}</div>
      ${actions}
    </li>`;
  }

  private renderChanges(result: ResultState): TemplateResult | typeof nothing {
    if (result.kind !== "ready") return nothing;
    return html`<section class="plan">
      <h3>Changes to your plan</h3>
      ${
        result.changes.length === 0
          ? html`<p class="muted">${NO_CHANGES}</p>`
          : html`<ul class="changes">
              ${result.changes.map((proposal) => this.renderChange(proposal))}
            </ul>`
      }
    </section>`;
  }

  override render(): TemplateResult | typeof nothing {
    const recorded = this.recorded;
    if (recorded === undefined) return nothing;
    const result = this.result ?? { kind: "waiting", since: Date.now() };
    return html`
      ${this.renderRules(recorded)} ${this.renderClaude(result)} ${this.renderChanges(result)}
      ${this.renderError()}
      <div class="actions close">
        ${textButton({
          icon: CHECK,
          label: "Close",
          className: "finish",
          primary: true,
          onClick: () => {
            this.close();
          },
        })}
      </div>
    `;
  }
}

customElements.define("tk-test-result", TkTestResult);
