import { css, html, nothing, type TemplateResult } from "lit";
import { shortTime } from "./format";
import type { PhotoCheck } from "./types";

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
    grid-template-columns: max-content minmax(0, 1fr);
    gap: var(--tk-space-1, 4px) var(--tk-space-3, 12px);
  }
  .seen .label {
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

/** What Claude saw in each area, and why it did not look. */
export function findingDetail(check: PhotoCheck): TemplateResult {
  const seen = SEEN.filter(([area]) => check.seen[area] !== undefined);
  return html`
    ${
      seen.length === 0
        ? nothing
        : html`<div class="seen">
            ${seen.map(
              ([area, label]) =>
                html`<span class="label">${label}</span> <span>${check.seen[area]}</span>`,
            )}
          </div>`
    }
    ${check.note === null ? nothing : html`<div class="muted note">${check.note}</div>`}
  `;
}
