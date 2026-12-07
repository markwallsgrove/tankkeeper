import { html, nothing, type TemplateResult } from "lit";
import type { TankkeeperApi } from "../api";
import { TkView, shared } from "../base";
import { shortTime } from "../format";
import type { Review } from "../types";

const REVIEWS_SHOWN = 20;

const TRIGGER_TEXT: Record<string, string> = {
  test: "Test",
  task: "Task",
  status: "Status change",
  contents: "Contents change",
  products: "Product change",
  problem: "Light or sensor problem",
  daily: "Daily",
};

function reviewItem(review: Review): TemplateResult {
  const triggers = review.triggers.map((trigger) => TRIGGER_TEXT[trigger] ?? trigger).join(", ");
  const waiting = review.proposal_ids.length;
  const applied = review.applied_ids.length;
  return html`<li class="review">
    <div class="muted">${shortTime(review.time)} · ${triggers}</div>
    <div>${review.result}</div>
    ${review.comment === null ? nothing : html`<div class="comment">Claude: ${review.comment}</div>`}
    ${review.note === null ? nothing : html`<div class="muted">${review.note}</div>`}
    ${
      applied === 0
        ? nothing
        : html`<div class="muted">
            ${applied} plan ${applied === 1 ? "change" : "changes"} applied
          </div>`
    }
    ${
      waiting === 0
        ? nothing
        : html`<div class="muted">
            ${waiting} plan ${waiting === 1 ? "change waits" : "changes wait"} for you
          </div>`
    }
  </li>`;
}

/** The latest reviews, with Claude's comments. */
export class TkClaude extends TkView {
  static override properties = {
    ...TkView.properties,
    reviews: { state: true },
  };

  static override styles = shared;

  declare reviews: Review[];

  constructor() {
    super();
    this.reviews = [];
  }

  protected override async load(api: TankkeeperApi): Promise<() => void> {
    const reviews = await api.call<{ reviews: Review[] }>("get_reviews", { limit: REVIEWS_SHOWN });
    return () => {
      this.reviews = reviews.reviews;
    };
  }

  override render(): TemplateResult {
    return html`<section>
      <h2>Reviews</h2>
      ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
      ${
        this.reviews.length === 0
          ? html`<p class="muted">No reviews yet.</p>`
          : html`<ul class="reviews">
              ${this.reviews.map(reviewItem)}
            </ul>`
      }
    </section>`;
  }
}

customElements.define("tk-claude", TkClaude);
