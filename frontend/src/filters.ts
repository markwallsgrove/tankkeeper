import { dayName } from "./format";
import type {
  CareDue,
  CareInterval,
  CareItem,
  CareKind,
  Field,
  FilterFitting,
  FilterMedia,
  TankFilter,
  Values,
} from "./types";

export const FILTER_TYPES = ["canister", "hang_on", "internal", "sponge", "sump", "other"];
export const MEDIA_KINDS = ["mechanical", "chemical", "biological", "other"];
export const FLOWS = ["normal", "weaker", "weak"];

const SUGGESTED = "A general suggestion. Change it to match the maker's manual.";

/** Days a new filter, medium or fitting gets when its form leaves them empty. */
export const SUGGESTIONS: Record<string, Partial<Record<CareKind, CareInterval>>> = {
  filter: {
    inspect: { watch_days: 7, act_days: 14, note: SUGGESTED },
    service: { watch_days: 28, act_days: 56, note: SUGGESTED },
  },
  mechanical: { clean: { watch_days: 14, act_days: 28, note: SUGGESTED } },
  chemical: { replace: { watch_days: 28, act_days: 42, note: SUGGESTED } },
  biological: { clean: { watch_days: 56, act_days: 84, note: SUGGESTED } },
  other: {},
  fitting: { clean: { watch_days: 28, act_days: 42, note: SUGGESTED } },
};

/** A new canister's service note: the intake strainer clogs too, and the inspect only sees the outlet. */
const CANISTER_SERVICE = `${SUGGESTED} Clean the intake strainer too.`;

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

export const FITTING_FIELDS: Field[] = [
  { name: "name", label: "Name", type: "text", required: true },
  { name: "clean_watch", label: "Clean, due after (days)", type: "number", step: "1" },
  { name: "clean_act", label: "Clean, late after (days)", type: "number", step: "1" },
  { name: "cleaned", label: "Last cleaned", type: "date" },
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

/** A fitting as set_filter takes it. */
export function fittingArg(fitting: FilterFitting): Values {
  return { id: fitting.id, name: fitting.name, clean: fitting.clean, cleaned: fitting.cleaned };
}

/** A fitting's form values: its fields with the clean interval as two numbers. */
export function fittingValues(fitting: FilterFitting): Values {
  return { ...fittingArg(fitting), ...intervalValues("clean", fitting.clean) };
}

/** The fitting from its form, changed or new. A new fitting gets the suggested clean. */
export function fittingFrom(values: Values, current?: FilterFitting): Values {
  const cleaned = "cleaned" in values ? values.cleaned : current?.cleaned;
  const clean = intervalFrom(values, "clean", current?.clean ?? null);
  return {
    ...(current === undefined ? {} : { id: current.id }),
    name: text(values.name, current?.name ?? ""),
    // Both fields emptied clears the schedule, so only undefined (untouched) falls back.
    clean:
      clean !== undefined
        ? clean
        : current === undefined
          ? (SUGGESTIONS.fitting?.clean ?? null)
          : current.clean,
    cleaned: typeof cleaned === "string" && cleaned !== "" ? cleaned : null,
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

/**
 * set_filter arguments from a filter form. A new filter gets the suggested inspect and service days,
 * and a new canister a spray bar to clean.
 */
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
  if (current === undefined && args.type === "canister") {
    const service = args.service as CareInterval | null;
    if (service?.note === SUGGESTED) args.service = { ...service, note: CANISTER_SERVICE };
    args.fittings = [fittingFrom({ name: "Spray bar" })];
  }
  return args;
}

/**
 * A job in the filter care form, keyed as record_filter_check's care, media id and fitting id:
 * "clean:sponge", "service:", "clean::spray_bar".
 */
export interface CareJob {
  key: string;
  label: string;
  /** How far off it is, "In 14 days" or "Due today"; empty for a job with no schedule. */
  when: string;
  due: CareDue | "unscheduled";
  /** Whether it cleans mechanical media, for the "Clean mechanical media" quick pick. */
  mechanical: boolean;
}

/** The form's jobs: the filter's own, the fittings', the media's in flow order, then jobs with no schedule. */
export interface CareJobs {
  filter: CareJob[];
  fittings: CareJob[];
  media: CareJob[];
  unscheduled: CareJob[];
}

/** A quick pick: the jobs it ticks. */
export interface CarePreset {
  label: string;
  keys: string[];
}

const DONE_VERBS: Record<CareKind, string> = {
  inspect: "Inspected",
  service: "Serviced",
  clean: "Cleaned",
  replace: "Replaced",
};

function jobKey(care: CareKind, mediaId: string | null, fittingId: string | null = null): string {
  return fittingId === null ? `${care}:${mediaId ?? ""}` : `${care}::${fittingId}`;
}

/** A care item's job key, as the care form keys it. */
export function careKey(item: CareItem): string {
  return jobKey(item.care, item.media_id, item.fitting_id);
}

function scheduled(item: CareItem, label: string, mechanical: boolean): CareJob {
  return {
    key: careKey(item),
    label,
    when: dueChip(item),
    due: item.due,
    mechanical,
  };
}

/** Each job the filter care form offers. Filter jobs show only when they have a schedule. */
export function careJobs(filter: TankFilter): CareJobs {
  const find = (care: CareKind, mediaId: string | null, fittingId: string | null = null) =>
    filter.care.find(
      (item) => item.care === care && item.media_id === mediaId && item.fitting_id === fittingId,
    );
  const jobs: CareJobs = { filter: [], fittings: [], media: [], unscheduled: [] };
  for (const care of ["inspect", "service"] as const) {
    const item = find(care, null);
    if (item !== undefined)
      jobs.filter.push(scheduled(item, `${DONE_VERBS[care]} the filter`, false));
  }
  for (const fitting of filter.fittings) {
    const label = `${DONE_VERBS.clean} ${fitting.name}`;
    const item = find("clean", null, fitting.id);
    if (item === undefined) {
      const key = jobKey("clean", null, fitting.id);
      jobs.unscheduled.push({ key, label, when: "", due: "unscheduled", mechanical: false });
    } else {
      jobs.fittings.push(scheduled(item, label, false));
    }
  }
  for (const media of filter.media) {
    for (const care of ["clean", "replace"] as const) {
      const label = `${DONE_VERBS[care]} ${media.name}`;
      const mechanical = care === "clean" && media.kind === "mechanical";
      const item = find(care, media.id);
      if (item === undefined) {
        const key = jobKey(care, media.id);
        jobs.unscheduled.push({ key, label, when: "", due: "unscheduled", mechanical });
      } else {
        jobs.media.push(scheduled(item, label, mechanical));
      }
    }
  }
  return jobs;
}

/** The jobs to tick when the form opens: the ones due or late. */
export function dueKeys(jobs: CareJobs): string[] {
  return [...jobs.filter, ...jobs.fittings, ...jobs.media]
    .filter((job) => job.due === "due" || job.due === "late")
    .map((job) => job.key);
}

/** Quick picks for the usual visits, each left out when it ticks nothing new. */
export function carePresets(jobs: CareJobs): CarePreset[] {
  const open = [...jobs.filter, ...jobs.fittings, ...jobs.media].filter(
    (job) => job.due !== "held",
  );
  const inspect = open.filter((job) => job.key === jobKey("inspect", null)).map((job) => job.key);
  const presets: CarePreset[] = [
    { label: "Inspect only", keys: inspect },
    {
      label: "Clean mechanical media",
      keys: [...inspect, ...open.filter((job) => job.mechanical).map((job) => job.key)],
    },
    { label: "Full service", keys: open.map((job) => job.key) },
  ];
  const seen = new Set<string>();
  return presets.filter((preset) => {
    const id = preset.keys.join(" ");
    if (preset.keys.length === 0 || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** record_filter_check arguments: the jobs ticked, the flow and the notes. */
export function careArgs(
  filter: TankFilter,
  keys: readonly string[],
  flow: string | null,
  notes: string,
): Values {
  const done = keys.map((key) => {
    const [care = "", mediaId = "", fittingId = ""] = key.split(":");
    if (fittingId !== "") return { care, fitting_id: fittingId };
    return mediaId === "" ? { care } : { care, media_id: mediaId };
  });
  const args: Values = { filter_id: filter.id, done };
  if (flow !== null) args.flow = flow;
  if (notes.trim() !== "") args.notes = notes.trim();
  return args;
}

const WORD = /[a-z0-9]+/g;
const LETTER = /[a-z]/;
/** Shorter name words, like "a" or "2", say too little to tie a task to a filter. */
const MIN_NAME_WORD = 3;
/** Words that say a task is filter care. */
const CARE_WORDS = new Set([
  "filter",
  "prefilter",
  "canister",
  "inspect",
  "service",
  "clean",
  "rinse",
  "wash",
  "replace",
  "media",
  "floss",
  "sponge",
  "sponges",
  "impeller",
]);

function words(text: string): string[] {
  return text.toLowerCase().match(WORD) ?? [];
}

function nameWords(name: readonly string[]): string[] {
  return name.filter(
    (word) => word.length >= MIN_NAME_WORD && LETTER.test(word) && word !== "filter",
  );
}

/** The filters with a word the task says, that no other filter's name has, among the words allowed. */
function namedBy(
  names: ReadonlyMap<TankFilter, string[]>,
  counts: ReadonlyMap<string, number>,
  said: readonly string[],
  allowed: (word: string) => boolean,
): TankFilter[] {
  return [...names].flatMap(([filter, name]) =>
    name.some((word) => allowed(word) && counts.get(word) === 1 && said.includes(word))
      ? [filter]
      : [],
  );
}

/**
 * The filter a task is about, or undefined when unsure. A task names a filter by its whole name,
 * taking the longest when one name holds another ("EFX 400" over "EFX"). In a task about filter
 * care, a word of the name no other filter has also names it ("Rinse the EFX"), a care word in the
 * name only when no other word does ("Rinse the sponge" for "Sponge filter"). With one filter, a
 * care task that says "filter" is about it. A one-word name in a task with no care word ("Feed the
 * shrimp") is not.
 */
export function filterForTask(
  text: string,
  filters: readonly TankFilter[],
): TankFilter | undefined {
  const active = filters.filter((filter) => filter.removed === null);
  const said = words(text);
  const care = said.some((word) => CARE_WORDS.has(word));
  const spoken = ` ${said.join(" ")} `;
  const whole = active
    .map((filter) => ({ filter, name: words(filter.name) }))
    .filter(({ name }) => name.length > (care ? 0 : 1) && spoken.includes(` ${name.join(" ")} `));
  const longest = Math.max(0, ...whole.map(({ name }) => name.length));
  const best = whole.filter(({ name }) => name.length === longest);
  if (best.length === 1) return best[0]?.filter;
  if (!care) return undefined;
  const names = new Map(active.map((filter) => [filter, nameWords(words(filter.name))]));
  const counts = new Map<string, number>();
  for (const name of names.values()) {
    for (const word of new Set(name)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  for (const allowed of [(word: string) => !CARE_WORDS.has(word), () => true]) {
    const named = namedBy(names, counts, said, allowed);
    if (named.length === 1) return named[0];
    if (named.length > 1) return undefined;
  }
  if (active.length === 1 && said.includes("filter")) return active[0];
  return undefined;
}

/** A filter care task's id: care-, the filter id, then the day it is due as YYYYMMDD. */
const CARE_TASK = /^care-(.+)-\d{8}$/;

/** The filter a care task is for, or undefined when the task is not filter care. */
export function careTaskFilter(taskId: string): string | undefined {
  return CARE_TASK.exec(taskId)?.[1];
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

/** How far off the job is in a few words: "In 3 days", "Due today", "2 days late". */
export function dueChip(item: CareItem): string {
  if (item.due === "held") return "On hold";
  const left = daysLeft(item);
  if (left > 1) return `In ${String(left)} days`;
  if (left === 1) return "Tomorrow";
  if (left === 0) return "Due today";
  return `${String(-left)} ${left === -1 ? "day" : "days"} late`;
}

/** The due text with the day: "Due in 3 days · Fri 5 Dec", "2 days overdue · since Wed 2 Dec". */
export function dueWhen(item: CareItem, today: string): string {
  const due = dueText(item);
  const left = daysLeft(item);
  if (item.due === "held" || left === 0) return due;
  return `${due} · ${left < 0 ? "since " : ""}${dayName(item.due_on, today)}`;
}

/** The job in its filter's card: "Clean Black sponge" for a medium or fitting, "Service the filter" for the filter. */
export function careLabel(item: CareItem): string {
  if (item.media_id !== null || item.fitting_id !== null) return item.text;
  return `${item.care.charAt(0).toUpperCase()}${item.care.slice(1)} the filter`;
}
