import { mdiBagSuitcaseOutline } from "@mdi/js";
import { css } from "lit";
import { dayName } from "./format";
import type { Away, Change, Values } from "./types";

export const SUITCASE = mdiBagSuitcaseOutline;

/** What staying away turns off, and what stays on. */
export const WHILE_AWAY =
  "While away: no reminders, no feeding, the Light problem alert stays on, and a report at 20:05 each evening.";

const DAY = 86_400_000;

function days(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY,
  );
}

/** How many days nobody is home. */
export function awayDays(period: Pick<Away, "start" | "end">): number {
  return days(period.start, period.end) + 1;
}

/** The period that covers the day, if any. */
export function awayOn(periods: readonly Away[], day: string): Away | undefined {
  return periods.find((period) => period.start <= day && day <= period.end);
}

/** The periods that have not ended by today, earliest first. */
export function awayAhead(periods: readonly Away[], today: string): Away[] {
  return periods
    .filter((period) => period.end >= today)
    .sort((a, b) => a.start.localeCompare(b.start));
}

/** The first and last days away in short words, such as "Mon 14 to Fri 18 Dec". */
export function awayRange(period: Pick<Away, "start" | "end">, today: string): string {
  const first = dayName(period.start, today);
  const last = dayName(period.end, today);
  const sameMonth = period.start.slice(0, 7) === period.end.slice(0, 7);
  return `${sameMonth ? first.split(" ").slice(0, 2).join(" ") : first} to ${last}`;
}

/** How far off the period is, such as "Away in 6 days", "Away tomorrow" or "Away, day 2 of 5". */
export function awayHeadline(period: Away, today: string): string {
  if (today >= period.start) {
    return `Away, day ${String(days(period.start, today) + 1)} of ${String(awayDays(period))}`;
  }
  const ahead = days(today, period.start);
  return ahead === 1 ? "Away tomorrow" : `Away in ${String(ahead)} days`;
}

/** What the day is to a period: the last day home or the first day back. */
export function edgeLabel(periods: readonly Away[], day: string): string | undefined {
  if (periods.some((period) => period.last_home === day)) return "Last day home";
  if (periods.some((period) => period.first_back === day)) return "First day back";
  return undefined;
}

/** Why a task is where it is because of a period: moved from a day, a task before going, or a catch-up. */
export function awayNote(
  periods: readonly Away[],
  taskId: string,
  today: string,
): string | undefined {
  for (const period of periods) {
    const change = period.changes.find((item) => item.task_id === taskId);
    if (change === undefined || change.to === null) continue;
    if (change.from === null) return change.to === period.last_home ? "Before you go" : "Catch-up";
    if (change.from !== change.to) return `Moved from ${dayName(change.from, today)}`;
  }
  return undefined;
}

/** The tasks the period added before going and after coming back, by text. */
export function awayExtras(period: Away): { prep: string[]; catchUp: string[] } {
  const added = period.changes.filter((change) => change.from === null && change.to !== null);
  return {
    prep: added.filter((change) => change.to === period.last_home).map((change) => change.text),
    catchUp: added.filter((change) => change.to !== period.last_home).map((change) => change.text),
  };
}

export type ReviewKind = "moved" | "skipped" | "added" | "removed" | "restored";

export interface ReviewRow {
  kind: ReviewKind;
  text: string;
  from: string | null;
  to: string | null;
}

export const REVIEW_HEADINGS: Record<ReviewKind, string> = {
  moved: "Moved",
  skipped: "Skipped",
  added: "Added",
  removed: "Taken away",
  restored: "Back on the plan",
};

function field(record: Values | null, name: string): string | null {
  const value = record?.[name];
  return typeof value === "string" ? value : null;
}

/** The task changes in a preview, each sorted under what happens to it. The away record itself is left out. */
export function reviewRows(changes: readonly Change[]): ReviewRow[] {
  return changes
    .filter((change) => change.collection === "tasks")
    .map((change) => {
      const from = field(change.before, "date");
      const to = field(change.after, "date");
      const text = field(change.after, "text") ?? field(change.before, "text") ?? "";
      const kind: ReviewKind =
        change.before === null
          ? "added"
          : change.after === null
            ? "removed"
            : from !== to
              ? "moved"
              : field(change.after, "state") === "skip"
                ? "skipped"
                : "restored";
      return { kind, text, from, to };
    })
    .sort((a, b) => (a.to ?? a.from ?? "").localeCompare(b.to ?? b.from ?? ""));
}

/** Away days are hatched grey, so they read as away without colour alone: they also say "Away". */
export const awayStyles = css`
  .hatched {
    background: repeating-linear-gradient(
      135deg,
      var(--tk-away-a, #f3f3f3) 0 8px,
      var(--tk-away-b, #ececec) 8px 16px
    );
  }
  .away-icon {
    box-sizing: border-box;
    width: 36px;
    height: 36px;
    border-radius: 999px;
    flex: none;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--tk-accent-text, var(--primary-color));
    background: var(--tk-accent-tint, transparent);
  }
  .away-icon svg.icon {
    width: 20px;
    height: 20px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--tk-space-2, 8px);
  }
  .chip {
    font: var(--tk-type-meta, 400 13px / 1.4 sans-serif);
    padding: 2px 10px;
    border-radius: 999px;
    background: var(--secondary-background-color, #f5f5f5);
  }
`;
