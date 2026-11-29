import type { Change, LogEntry } from "./types";

const SOURCES: Record<string, string> = {
  panel: "Panel",
  mcp: "Claude (MCP)",
  assist: "Assist",
  notification: "Notification",
  rule: "Rule",
  review: "Review",
  camera: "Camera",
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** The date as YYYY-MM-DD and the minutes since midnight, in a time zone or the browser's. */
export function zoned(date: Date, timeZone?: string): { day: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
  return {
    day: `${part("year")}-${part("month")}-${part("day")}`,
    minutes: Number(part("hour")) * 60 + Number(part("minute")),
  };
}

/** The date as YYYY-MM-DD, in a time zone or the browser's. */
export function isoDate(date: Date, timeZone?: string): string {
  return zoned(date, timeZone).day;
}

export function addDays(day: string, days: number): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}

const DAY_NAME = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const DAY_NAME_YEAR = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const NEAR: Record<number, string> = { [-1]: "Yesterday", 0: "Today", 1: "Tomorrow" };

/** A YYYY-MM-DD day in short words, such as "Tue 1 Dec". The year shows when it is not today's. */
export function dayName(day: string, today: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return (day.slice(0, 4) === today.slice(0, 4) ? DAY_NAME : DAY_NAME_YEAR)
    .format(date)
    .replace(",", "");
}

/** A YYYY-MM-DD day in words, such as "Today, Sun 29 Nov" or "Tue 1 Dec". The year shows when it is not today's. */
export function dayTitle(day: string, today: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  const name = dayName(day, today);
  const offset = Math.round((date.getTime() - new Date(`${today}T00:00:00Z`).getTime()) / DAY);
  const near = NEAR[offset];
  return near === undefined ? name : `${near}, ${name}`;
}

/** A time as local YYYY-MM-DD HH:MM. */
export function shortTime(time: string): string {
  const date = new Date(time);
  return `${isoDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago a time was, in words for a list: up to a week, then the local date. */
export function relativeTime(time: string, now: Date = new Date()): string {
  const date = new Date(time);
  const ago = now.getTime() - date.getTime();
  if (ago < MINUTE) return "just now";
  if (ago < HOUR) return `${String(Math.floor(ago / MINUTE))} min ago`;
  if (ago < DAY) return `${String(Math.floor(ago / HOUR))} h ago`;
  if (ago < 2 * DAY) return "yesterday";
  if (ago < 7 * DAY) return `${String(Math.floor(ago / DAY))} days ago`;
  return isoDate(date);
}

export function sourceText(source: string): string {
  return SOURCES[source] ?? source;
}

function valueText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function changeText(change: Change): string {
  if (change.before === null) return `Added to ${change.collection}`;
  if (change.after === null) return `Removed from ${change.collection}`;
  const { before, after } = change;
  const fields = Object.keys(after).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  const parts = fields.map((key) => `${key} ${valueText(before[key])} → ${valueText(after[key])}`);
  return `${change.collection}: ${parts.join(", ")}`;
}

function withNotes(text: string, ...extra: (string | null | undefined)[]): string {
  const notes = extra.filter((item): item is string => typeof item === "string" && item !== "");
  return [text, ...notes].join(". ");
}

export function logText(entry: LogEntry): string {
  if (entry.kind === "dose") {
    return withNotes(
      `Dose: ${entry.product ?? ""} ${String(entry.amount_ml ?? 0)} ml`,
      entry.why,
      entry.notes,
    );
  }
  if (entry.kind === "test") {
    const values = Object.entries(entry.values ?? {})
      .map(([key, value]) => `${key} ${String(value)}`)
      .join(", ");
    const where = entry.source === "tap" ? "Tap" : "Tank";
    return withNotes(`${where} test: ${values}`, entry.notes);
  }
  const parts = [...(entry.tasks ?? [])];
  if (typeof entry.water_change_percent === "number") {
    parts.push(`${String(entry.water_change_percent)}% water change`);
  }
  if (typeof entry.water_litres === "number") parts.push(`${String(entry.water_litres)} l water`);
  return withNotes(parts.join(". "), entry.why, entry.notes);
}
