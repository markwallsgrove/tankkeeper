import { html, svg, type TemplateResult } from "lit";
import { dayName } from "./format";
import type {
  CareInterval,
  CareItem,
  CareKind,
  Field,
  FilterMedia,
  TankFilter,
  Values,
} from "./types";

export const FILTER_TYPES = ["canister", "hang_on", "internal", "sponge", "sump", "other"];
export const MEDIA_KINDS = ["mechanical", "chemical", "biological", "other"];
export const FLOWS = ["normal", "weaker", "weak"];

const SUGGESTED = "A general suggestion. Change it to match the maker's manual.";

/** Days a new filter or medium gets when its form leaves them empty. */
export const SUGGESTIONS: Record<string, Partial<Record<CareKind, CareInterval>>> = {
  filter: {
    inspect: { watch_days: 7, act_days: 14, note: SUGGESTED },
    service: { watch_days: 28, act_days: 56, note: SUGGESTED },
  },
  mechanical: { clean: { watch_days: 14, act_days: 28, note: SUGGESTED } },
  chemical: { replace: { watch_days: 28, act_days: 42, note: SUGGESTED } },
  biological: { clean: { watch_days: 56, act_days: 84, note: SUGGESTED } },
  other: {},
};

export const FILTER_FIELDS: Field[] = [
  { name: "name", label: "Make and model", type: "text", required: true },
  { name: "type", label: "Type", type: "select", options: FILTER_TYPES, required: true },
  { name: "set_up", keep: true, label: "Running since", type: "date" },
  { name: "flow_lph", label: "Rated flow (L/h)", type: "number", step: "1" },
  { name: "inspect_watch", label: "Inspect, due after (days)", type: "number", step: "1" },
  { name: "inspect_act", label: "Inspect, late after (days)", type: "number", step: "1" },
  { name: "service_watch", label: "Service, due after (days)", type: "number", step: "1" },
  { name: "service_act", label: "Service, late after (days)", type: "number", step: "1" },
  { name: "notes", label: "Notes", type: "textarea" },
];

export const MEDIA_FIELDS: Field[] = [
  { name: "name", label: "Name", type: "text", required: true },
  { name: "kind", label: "Kind", type: "select", options: MEDIA_KINDS, required: true },
  { name: "clean_watch", label: "Clean, due after (days)", type: "number", step: "1" },
  { name: "clean_act", label: "Clean, late after (days)", type: "number", step: "1" },
  { name: "replace_watch", label: "Replace, due after (days)", type: "number", step: "1" },
  { name: "replace_act", label: "Replace, late after (days)", type: "number", step: "1" },
  { name: "cleaned", label: "Last cleaned", type: "date" },
  { name: "replaced", label: "Last replaced or put in", type: "date" },
];

const CARE_NAMES: [CareKind, string][] = [
  ["inspect", "Inspect"],
  ["service", "Service"],
  ["clean", "Clean"],
  ["replace", "Replace"],
];

/** "every 14 to 28 days", or "never" without an interval. */
export function intervalText(interval: CareInterval | null): string {
  if (interval === null) return "never";
  return interval.watch_days === interval.act_days
    ? `every ${String(interval.watch_days)} days`
    : `every ${String(interval.watch_days)} to ${String(interval.act_days)} days`;
}

/** An interval as the two number fields of a form. */
export function intervalValues(prefix: string, interval: CareInterval | null): Values {
  return {
    [`${prefix}_watch`]: interval?.watch_days ?? null,
    [`${prefix}_act`]: interval?.act_days ?? null,
  };
}

/**
 * The interval from a form's two number fields, or undefined when neither changed.
 * One empty field takes the other's days; both empty clears the interval.
 */
export function intervalFrom(
  values: Values,
  prefix: string,
  current: CareInterval | null,
): CareInterval | null | undefined {
  const watchKey = `${prefix}_watch`;
  const actKey = `${prefix}_act`;
  if (!(watchKey in values) && !(actKey in values)) return undefined;
  const days = (key: string, before: number | undefined): number | null => {
    const value = key in values ? values[key] : before;
    return typeof value === "number" ? value : null;
  };
  const watch = days(watchKey, current?.watch_days);
  const act = days(actKey, current?.act_days);
  if (watch === null && act === null) return null;
  return {
    watch_days: watch ?? act ?? 0,
    act_days: act ?? watch ?? 0,
    note: current?.note ?? null,
  };
}

/** A medium as set_filter takes it. */
export function mediaArg(media: FilterMedia): Values {
  return {
    id: media.id,
    name: media.name,
    kind: media.kind,
    clean: media.clean,
    replace: media.replace,
    cleaned: media.cleaned,
    replaced: media.replaced,
  };
}

/** A medium's form values: its fields with each interval as two numbers. */
export function mediaValues(media: FilterMedia): Values {
  return {
    ...mediaArg(media),
    ...intervalValues("clean", media.clean),
    ...intervalValues("replace", media.replace),
  };
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** The medium from its form, changed or new. A new medium gets its kind's suggestions. */
export function mediaFrom(values: Values, current?: FilterMedia): Values {
  const kind = text(values.kind, current?.kind ?? "other");
  const suggested = current === undefined ? (SUGGESTIONS[kind] ?? {}) : {};
  const interval = (care: "clean" | "replace"): CareInterval | null =>
    intervalFrom(values, care, current?.[care] ?? null) ??
    current?.[care] ??
    suggested[care] ??
    null;
  const date = (name: "cleaned" | "replaced"): string | null => {
    const value = name in values ? values[name] : current?.[name];
    return typeof value === "string" && value !== "" ? value : null;
  };
  return {
    ...(current === undefined ? {} : { id: current.id }),
    name: text(values.name, current?.name ?? ""),
    kind,
    clean: interval("clean"),
    replace: interval("replace"),
    cleaned: date("cleaned"),
    replaced: date("replaced"),
  };
}

/** A filter's form values. */
export function filterValues(filter: TankFilter): Values {
  return {
    name: filter.name,
    type: filter.type,
    set_up: filter.set_up,
    flow_lph: filter.flow_lph,
    notes: filter.notes,
    ...intervalValues("inspect", filter.inspect),
    ...intervalValues("service", filter.service),
  };
}

/** set_filter arguments from a filter form. A new filter gets the suggested inspect and service days. */
export function filterArgs(values: Values, current?: TankFilter): Values {
  const args: Values = {};
  for (const name of ["name", "type", "set_up", "notes"]) {
    if (name in values) args[name] = values[name];
  }
  if ("flow_lph" in values) args.flow_lph = values.flow_lph;
  for (const care of ["inspect", "service"] as const) {
    const interval = intervalFrom(values, care, current?.[care] ?? null);
    if (interval !== undefined) args[care] = interval;
    else if (current === undefined) args[care] = SUGGESTIONS.filter?.[care] ?? null;
  }
  if (args.set_up === "") delete args.set_up;
  return args;
}

/** The check form: a box for each care trigger, the flow and notes. */
export function checkFields(filter: TankFilter): Field[] {
  const boxes: Field[] = [];
  for (const [care, verb] of CARE_NAMES.slice(0, 2)) {
    if (filter[care as "inspect" | "service"] !== null) {
      boxes.push({ name: `${care}:`, label: `${verb} ${filter.name}`, type: "checkbox" });
    }
  }
  for (const media of filter.media) {
    for (const [care, verb] of CARE_NAMES.slice(2)) {
      boxes.push({ name: `${care}:${media.id}`, label: `${verb} ${media.name}`, type: "checkbox" });
    }
  }
  return [
    ...boxes,
    { name: "flow", label: "Flow at the outlet", type: "select", options: FLOWS },
    { name: "notes", label: "Notes", type: "textarea" },
  ];
}

/** record_filter_check arguments from the check form. */
export function checkArgs(filter: TankFilter, values: Values): Values {
  const done = Object.entries(values)
    .filter(([name, value]) => name.includes(":") && value === true)
    .map(([name]) => {
      const [care = "", mediaId = ""] = name.split(":");
      return mediaId === "" ? { care } : { care, media_id: mediaId };
    });
  const args: Values = { filter_id: filter.id, done };
  if (typeof values.flow === "string" && values.flow !== "") args.flow = values.flow;
  if (typeof values.notes === "string" && values.notes !== "") args.notes = values.notes;
  return args;
}

/** The next job: the soonest care item that is not held. */
export function nextJob(filter: TankFilter): CareItem | undefined {
  return filter.care.find((item) => item.due !== "held");
}

/** Days left until an item is due; below 0 once due. */
export function daysLeft(item: CareItem): number {
  return item.watch_days - item.days;
}

/** How far through its interval an item is, 0 to 1. */
export function used(item: CareItem): number {
  return Math.min(1, Math.max(0, item.days / item.watch_days));
}

/** "Due in 3 days", "Due today", "2 days overdue" and so on. */
export function dueText(item: CareItem): string {
  if (item.due === "held") return "On hold while cycling";
  const left = daysLeft(item);
  if (left > 1) return `Due in ${String(left)} days`;
  if (left === 1) return "Due tomorrow";
  if (left === 0) return "Due today";
  return `${String(-left)} ${left === -1 ? "day" : "days"} overdue`;
}

/** The due text with the day: "Due in 3 days · Fri 5 Dec", "2 days overdue · since Wed 2 Dec". */
export function dueWhen(item: CareItem, today: string): string {
  const due = dueText(item);
  const left = daysLeft(item);
  if (item.due === "held" || left === 0) return due;
  return `${due} · ${left < 0 ? "since " : ""}${dayName(item.due_on, today)}`;
}

/** The job in its filter's card: "Clean Black sponge" for a medium, "Service the filter" for the filter. */
export function careLabel(item: CareItem): string {
  if (item.media_id !== null) return item.text;
  return `${item.care.charAt(0).toUpperCase()}${item.care.slice(1)} the filter`;
}

/** A ring: the arc is the time used, the middle shows the days left or over. */
export function ring(item: CareItem, size: number): TemplateResult {
  const left = daysLeft(item);
  const stroke = 6;
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  const centre = size / 2;
  return html`<svg
    class="ring ${item.due}"
    width=${size}
    height=${size}
    viewBox="0 0 ${size} ${size}"
    role="img"
    aria-label="${careLabel(item)}: ${dueText(item)}"
  >
    ${svg`<circle class="track" cx=${centre} cy=${centre} r=${radius} stroke-width=${stroke} fill="none"></circle>
      <circle
        class="arc"
        cx=${centre}
        cy=${centre}
        r=${radius}
        stroke-width=${stroke}
        fill="none"
        stroke-linecap="round"
        stroke-dasharray="${length * used(item)} ${length}"
        transform="rotate(-90 ${centre} ${centre})"
      ></circle>
      <text class="days" x=${centre} y=${centre - 6} text-anchor="middle" dominant-baseline="central">${String(Math.abs(left))}</text>
      <text class="unit" x=${centre} y=${centre + 14} text-anchor="middle" dominant-baseline="central">${left < 0 ? "days over" : "days left"}</text>`}
  </svg>`;
}
