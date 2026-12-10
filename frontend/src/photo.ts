import { css, html, nothing, svg, type TemplateResult } from "lit";
import { shortTime } from "./format";
import type { AreaStatus, PhotoCheck, Trend } from "./types";

export const REASONS: Record<PhotoCheck["reason"], string> = {
  daily: "Daily",
  test: "After a test",
  manual: "Check now",
  chat: "Asked in a chat",
  area: "Area you chose",
  thorough: "Thorough",
};

const SEEN: [string, string][] = [
  ["water", "Water"],
  ["algae", "Algae"],
  ["plants", "Plants"],
  ["fish", "Fish"],
  ["level", "Water level"],
];

const CHIPS: Record<Trend | Exclude<AreaStatus, "problem">, { label: string; path: string }> = {
  better: { label: "Better", path: "M12 19V5M5 12l7-7 7 7" },
  worse: { label: "Worse", path: "M12 5v14M5 12l7 7 7-7" },
  same: { label: "Same", path: "M5 12h14M13 6l6 6-6 6" },
  good: { label: "Good", path: "M5 12.5l4.5 4.5L19 7.5" },
  unseen: { label: "Not seen", path: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM4 20L20 4" },
};

/** How a photo check's photo and text look. */
export const photoStyles = css`
  .photo {
    display: block;
    width: 100%;
    max-width: 640px;
    height: auto;
    border-radius: 8px;
    margin: 8px 0;
  }
  .summary {
    font-weight: 500;
  }
  .suggestion {
    padding: var(--tk-space-2, 8px) var(--tk-space-3, 12px);
    border-radius: var(--tk-radius-control, 8px);
    background: var(--tk-accent-tint, var(--secondary-background-color));
  }
  .seen {
    display: grid;
  }
  .seen .area {
    display: grid;
    gap: var(--tk-space-2, 8px);
    padding: var(--tk-space-3, 12px) 0;
    border-top: 1px solid var(--divider-color);
  }
  .seen .area:first-child {
    border-top: 0;
    padding-top: 0;
  }
  .seen .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--tk-space-2, 8px);
  }
  .seen .label {
    font-weight: 500;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: var(--tk-space-1, 4px);
    padding: 2px var(--tk-space-2, 8px);
    border-radius: 999px;
    font: var(--tk-type-meta);
    font-weight: 500;
  }
  .chip svg {
    width: 12px;
    height: 12px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2.4;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .chip.better,
  .chip.good {
    color: var(--tk-ok);
    background: var(--tk-ok-tint);
  }
  .chip.worse {
    color: var(--tk-watch);
    background: var(--tk-watch-tint);
  }
  .chip.same,
  .chip.unseen {
    color: var(--secondary-text-color);
    background: var(--secondary-background-color);
  }
  .trend {
    display: flex;
    flex-direction: column;
    gap: var(--tk-space-1, 4px);
    margin-top: var(--tk-space-3, 12px);
    padding: var(--tk-space-3, 12px);
    border-radius: var(--tk-radius-control, 8px);
    background: var(--secondary-background-color);
  }
  .trend .head {
    font: var(--tk-type-meta);
    font-weight: 500;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--secondary-text-color);
  }
`;

/** A photo check's photo, or nothing once it is no longer kept. */
export function photo(check: PhotoCheck): TemplateResult | typeof nothing {
  return check.photo_url === null
    ? nothing
    : html`<img class="photo" src=${check.photo_url} alt="The tank at ${shortTime(check.time)}" />`;
}

/** When a photo check ran and why. */
export function heading(check: PhotoCheck): string {
  return `${shortTime(check.time)} · ${REASONS[check.reason]}`;
}

/** Whether Claude found an issue, when Claude looked at the photo. */
export function verdict(check: PhotoCheck): TemplateResult | typeof nothing {
  if (!check.asked) return nothing;
  return html`<strong class="verdict">${check.issue ? "Issue found" : "No issue found"}</strong>`;
}

/** What Claude saw in a photo, or why it did not look. */
export function finding(check: PhotoCheck): TemplateResult {
  return html`${findingHead(check)} ${findingDetail(check)}`;
}

/** The question asked, Claude's summary and suggestion. */
export function findingHead(check: PhotoCheck): TemplateResult {
  return html`
    ${check.question === null ? nothing : html`<div class="question">You asked: ${check.question}</div>`}
    ${check.summary === null ? nothing : html`<div class="summary">${check.summary}</div>`}
    ${check.suggestion === null ? nothing : html`<div class="suggestion">Suggested: ${check.suggestion}</div>`}
  `;
}

/** What Claude saw in each area and how it looks or changed, why Claude did not look, and what is trending. */
export function findingDetail(check: PhotoCheck): TemplateResult {
  const seen = SEEN.filter(([area]) => check.seen[area] !== undefined);
  const marked = seen.some(([area]) => mark(check, area) !== undefined);
  return html`
    ${
      seen.length === 0
        ? nothing
        : html`<div class="seen">
            ${seen.map(
              ([area, label]) =>
                html`<div class="area">
                  <div class="head">
                    <span class="label">${label}</span>
                    ${marked ? html`<span class="change">${chip(mark(check, area))}</span>` : nothing}
                  </div>
                  <span>${check.seen[area]}</span>
                </div>`,
            )}
          </div>`
    }
    ${check.note === null ? nothing : html`<div class="muted note">${check.note}</div>`}
    ${
      check.trend === null
        ? nothing
        : html`<div class="trend">
            <span class="head"
              >${check.trend_days > 1 ? `Last ${String(check.trend_days)} days` : "Today"}</span
            >
            <span class="said">${check.trend}</span>
          </div>`
    }
  `;
}

/** How an area changed, else whether it looks good or is out of view; nothing for a problem that did not change. */
function mark(check: PhotoCheck, area: string): keyof typeof CHIPS | undefined {
  const status = check.statuses[area];
  return check.trends[area] ?? (status === "problem" ? undefined : status);
}

/** A chip saying how an area changed or looks, or nothing. */
function chip(mark: keyof typeof CHIPS | undefined): TemplateResult | typeof nothing {
  if (mark === undefined) return nothing;
  const { label, path } = CHIPS[mark];
  return html`<span class="chip ${mark}"
    ><svg viewBox="0 0 24 24" aria-hidden="true">${svg`<path d=${path}></path>`}</svg>${label}</span
  >`;
}
