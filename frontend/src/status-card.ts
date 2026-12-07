import { css, html, nothing, svg, type TemplateResult } from "lit";
import { LABELS, nameAndUnit, type TestValue } from "./charts";
import { dayName, isoDate, shortTime } from "./format";
import type { CheckIn, Level, RuleReading, RuleResult, ValueChange } from "./types";

export const LEVELS: Record<Level, string> = { on_course: "On course", watch: "Watch", act: "Act" };
/** How many checks the Why panel lists before "Show more", when every check is on course. */
export const CHECKS_SHOWN = 4;

/** The short name of each rule, for a row of the Why panel. */
const RULE_NAMES: Record<string, string> = {
  ammonia: "Ammonia",
  nitrite: "Nitrite",
  ph: "pH",
  cycle_stalled: "Cycle",
  test_overdue: "Tests",
  dose_skipped: "Doses",
  plan_ends: "Plan",
  light: "Lights",
  filter: "Filter",
  feeding: "Feeding",
};
/** Values that are better lower when no rule judges them: the waste a tank makes. */
const LOWER_IS_BETTER: ReadonlySet<string> = new Set([
  "ammonia",
  "nitrite",
  "nitrate",
  "phosphate",
]);
const WHY_HEADS: Record<Level, string> = {
  on_course: "Why it is on course",
  watch: "Why it needs watching",
  act: "Why you need to act",
};
/** Worst first. */
const SEVERITY: Record<Level, number> = { act: 0, watch: 1, on_course: 2 };

/** Which way a value went since the test before. */
export type Move = "up" | "down" | "same";
/** What a move means for the tank. Steady also covers a move that is neither good nor bad. */
export type Tone = "better" | "steady" | "worse" | "outside";

export interface Trend {
  move: Move;
  tone: Tone;
}

/** How a value of the newest test moved, judged by the rule on it when there is one. */
export function valueTrend(change: ValueChange, rule: RuleResult | undefined): Trend {
  const move: Move =
    change.before === null || change.before === change.after
      ? "same"
      : change.after > change.before
        ? "up"
        : "down";
  if (rule?.level === "act") return { move, tone: "outside" };
  if (move === "same") return { move, tone: "steady" };
  const better = betterWay(change.name, rule?.reading ?? null);
  if (better === null) return { move, tone: "steady" };
  return { move, tone: move === better ? "better" : "worse" };
}

/** The way a value gets better, or null when either way can be fine. */
function betterWay(name: string, reading: RuleReading | null): Move | null {
  if (reading !== null) return reading.bound === "max" ? "down" : "up";
  return LOWER_IS_BETTER.has(name) ? "down" : null;
}

/** The rows of the Why panel: the problems worst first, and how many on-course checks wait behind "Show". */
export function whyRows(
  rules: readonly RuleResult[],
  open: boolean,
): { shown: RuleResult[]; hidden: number; problems: number; toggles: boolean } {
  const problems = rules
    .filter((rule) => rule.level !== "on_course")
    .sort((a, b) => SEVERITY[a.level] - SEVERITY[b.level]);
  const onCourse = rules.filter((rule) => rule.level === "on_course");
  if (problems.length > 0) {
    const toggles = onCourse.length > 0;
    return open
      ? { shown: [...problems, ...onCourse], hidden: 0, problems: problems.length, toggles }
      : { shown: problems, hidden: onCourse.length, problems: problems.length, toggles };
  }
  const shown = open ? [...rules] : rules.slice(0, CHECKS_SHOWN);
  return {
    shown,
    hidden: rules.length - shown.length,
    problems: 0,
    toggles: rules.length > CHECKS_SHOWN,
  };
}

/** How full a max limit's meter is: the value as a share of the act limit, from 0 to 1. */
export function meterShare(reading: RuleReading): number {
  if (reading.act <= 0) return reading.value > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, reading.value / reading.act));
}

/** A value with its unit, such as "1.5 ppm", or "7.2" for pH. */
function withUnit(value: number, unit: string): string {
  return unit === "" ? String(value) : `${String(value)} ${unit}`;
}

const STROKE = "fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round";
const BADGE_PATHS: Record<Move | Level, string> = {
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  same: "M6 12h12",
  on_course: "M5 12.5l4.5 4.5L19 7",
  watch: "M12 6v8M12 18v.5",
  act: "M7 7l10 10M17 7L7 17",
};
const CHEVRON = "M6 9l6 6 6-6";

/** A round badge with a stroked mark, coloured by its class. */
function badge(mark: Move | Level, tone: string): TemplateResult {
  return html`<span class="badge ${tone}" aria-hidden="true"
    ><svg viewBox="0 0 24 24">
      ${svg`<path d=${BADGE_PATHS[mark]} style=${STROKE}></path>`}
    </svg></span
  >`;
}

function valueName(name: string): [string, string] {
  return Object.hasOwn(LABELS, name) ? nameAndUnit(name as TestValue) : [name, ""];
}

/** What the newest water test changed: the status, and each value with how it moved. */
export function renderCheckInPanel(found: CheckIn, rules: readonly RuleResult[]): TemplateResult {
  const lead =
    found.before === found.after
      ? html`The status stayed <span class="lvl ${found.after}">${LEVELS[found.after]}</span>.`
      : html`The status changed from ${LEVELS[found.before]} to
          <span class="lvl ${found.after}">${LEVELS[found.after]}</span>.`;
  return html`<div class="panel check-in">
    <p class="eyebrow">Since your water test at ${testedAt(found.time)}</p>
    <p class="lead">${lead}</p>
    <ul class="checks">
      ${found.values.map((change) => {
        const [name, unit] = valueName(change.name);
        const trend = valueTrend(
          change,
          rules.find((rule) => rule.rule === change.name),
        );
        return html`<li class="check" data-value=${change.name}>
          ${badge(trend.move, trend.tone)}<span class="name">${name}</span
          ><span class="val">${withUnit(change.after, unit)}</span
          ><span class="sub">${moveText(change, trend.move, unit)}</span>
        </li>`;
      })}
    </ul>
    <div class="key">
      ${badge("up", "better")}<span>Better</span> ${badge("same", "steady")}<span>Steady</span>
      ${badge("up", "worse")}<span>Worse, inside limit</span> ${badge("up", "outside")}<span
        >Outside limit</span
      >
    </div>
  </div>`;
}

function moveText(change: ValueChange, move: Move, unit: string): string {
  if (change.before === null) return "First test";
  if (move === "same") return "No change";
  return `${move === "up" ? "Up" : "Down"} from ${withUnit(change.before, unit)}`;
}

/** Why the tank has its status: the problems worst first, the rest on asking. */
export function renderWhyPanel(
  level: Level | null,
  rules: readonly RuleResult[],
  open: boolean,
  onToggle: () => void,
): TemplateResult {
  const { shown, hidden, problems, toggles } = whyRows(rules, open);
  const toggle = !toggles
    ? nothing
    : html`<button class="more" type="button" aria-expanded=${String(open)} @click=${onToggle}>
        ${toggleText(open, hidden, problems > 0)}
        <svg viewBox="0 0 24 24" class=${open ? "up" : ""}>
          ${svg`<path d=${CHEVRON} style=${STROKE}></path>`}
        </svg>
      </button>`;
  return html`<div class="panel why">
    <p class="eyebrow">${level === null ? "Not checked yet" : WHY_HEADS[level]}</p>
    <p class="lead">${whyLead(rules, shown.length)}</p>
    ${
      shown.length === 0
        ? nothing
        : html`<ul class="checks">
            ${shown.map((rule) => renderRule(rule))}
          </ul>`
    }
    ${toggle}
  </div>`;
}

function toggleText(open: boolean, hidden: number, problems: boolean): string {
  if (open) return problems ? "Hide checks on course" : "Show fewer checks";
  const checks = hidden === 1 ? "check" : "checks";
  return problems
    ? `Show ${String(hidden)} ${checks} on course`
    : `Show ${String(hidden)} more ${checks}`;
}

function whyLead(rules: readonly RuleResult[], shown: number): TemplateResult {
  if (rules.length === 0) return html`No check has a result yet.`;
  const act = rules.filter((rule) => rule.level === "act").length;
  const watch = rules.filter((rule) => rule.level === "watch").length;
  const checks = (count: number): string => `${String(count)} ${count === 1 ? "check" : "checks"}`;
  if (act > 0) {
    return watch === 0
      ? html`<strong>${checks(act)}</strong> failed.`
      : html`<strong>${checks(act)}</strong> failed,
          <strong>${watch}</strong> ${watch === 1 ? "is" : "are"} close.`;
  }
  if (watch > 0) {
    return watch === 1
      ? html`<strong>1 check</strong> is close to its limit.`
      : html`<strong>${checks(watch)}</strong> are close to their limit.`;
  }
  return shown === rules.length
    ? html`<strong>All ${rules.length}</strong>
        ${rules.length === 1 ? "check passes" : "checks pass"}.`
    : html`<strong>${shown} of ${rules.length}</strong> checks shown, all passing.`;
}

const RULE_TONES: Record<Level, string> = { on_course: "better", watch: "worse", act: "outside" };

function renderRule(rule: RuleResult): TemplateResult {
  const { reading } = rule;
  return html`<li class="check" data-rule=${rule.rule}>
    ${badge(rule.level, RULE_TONES[rule.level])}<span class="name"
      >${RULE_NAMES[rule.rule] ?? rule.rule}</span
    ><span class="val">${reading === null ? nothing : withUnit(reading.value, reading.unit)}</span>
    <span class="sub">
      ${
        reading === null
          ? rule.reason
          : html`${
              reading.bound === "max"
                ? html`<span class="meter ${RULE_TONES[rule.level]}"
                    ><i style="width:${Math.round(meterShare(reading) * 100)}%"></i
                  ></span>`
                : nothing
            }${limitText(rule.level, reading)}`
      }
    </span>
    ${rule.action === null ? nothing : html`<span class="sub todo">${rule.action}</span>`}
  </li>`;
}

/** The limit a reading is held to, in words, with the day of its test. */
function limitText(level: Level, reading: RuleReading): string {
  const tested = `tested ${reading.day}`;
  const watch = withUnit(reading.watch, reading.unit);
  const act = withUnit(reading.act, reading.unit);
  if (reading.bound === "max") {
    if (level === "on_course") return `Limit ${watch} · ${tested}`;
    if (level === "watch") return `Over ${watch} · Act over ${act} · ${tested}`;
    return `Over the ${act} limit · ${tested}`;
  }
  if (level === "on_course") return `At or above ${watch} · ${tested}`;
  if (level === "watch") return `Under ${watch} · Act under ${act} · ${tested}`;
  return `Under ${act} · ${tested}`;
}

/** When a water test was, such as "20:38", or "20:38 on 2 Dec" before today. */
function testedAt(time: string): string {
  const full = shortTime(time);
  const day = full.slice(0, 10);
  const today = isoDate(new Date());
  return day === today
    ? full.slice(11)
    : `${full.slice(11)} on ${dayName(day, today).replace(/^\S+ /, "")}`;
}

/** The status card: tinted by its level, with two white panels inside. */
export const statusCardStyles = css`
  #status {
    --tone: var(--secondary-text-color);
    border-color: transparent;
    background: var(--secondary-background-color);
    padding: var(--tk-space-6);
    border-radius: 16px;
    margin: 0 0 var(--tk-space-5);
  }
  #status.on_course {
    --tone: var(--tk-ok);
    background: var(--tk-ok-tint);
  }
  #status.watch {
    --tone: var(--tk-watch);
    background: var(--tk-watch-tint);
  }
  #status.act {
    --tone: var(--tk-act);
    background: var(--tk-act-tint);
  }
  #status .panels {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
    gap: var(--tk-space-4);
    align-items: start;
  }
  #status .panel {
    display: grid;
    gap: 14px;
    min-width: 0;
    padding: 20px 24px;
    border-radius: 12px;
    background: var(--card-background-color, #fff);
  }
  #status .eyebrow {
    margin: 0;
    font: 500 12px / 1.4 var(--ha-font-family-body, Roboto, system-ui, sans-serif);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--secondary-text-color);
  }
  #status .lead {
    margin: 0;
    font-size: 17px;
  }
  #status .lvl {
    font-weight: 700;
  }
  #status .lvl.on_course {
    color: var(--tk-ok);
  }
  #status .lvl.watch {
    color: var(--tk-watch);
  }
  #status .lvl.act {
    color: var(--tk-act);
  }
  #status ul.checks {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
  }
  #status li.check {
    display: grid;
    grid-template-columns: 22px 1fr auto;
    gap: 4px 12px;
    align-items: center;
    padding: 10px 0;
    border: none;
    border-top: 1px solid var(--divider-color);
  }
  #status li.check:first-child {
    border-top: none;
    padding-top: 0;
  }
  #status .name {
    font-weight: 500;
  }
  #status .val {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  #status .sub {
    grid-column: 2 / 4;
    display: flex;
    align-items: center;
    gap: 10px;
    font: var(--tk-type-meta);
    color: var(--secondary-text-color);
  }
  #status .sub.todo {
    color: var(--primary-text-color);
  }
  #status .meter {
    flex: 0 0 96px;
    height: 4px;
    border-radius: 2px;
    background: var(--divider-color);
    overflow: hidden;
  }
  #status .meter i {
    display: block;
    height: 100%;
    background: var(--tk-ok);
  }
  #status .meter.worse i {
    background: var(--tk-watch);
  }
  #status .meter.outside i {
    background: var(--tk-act);
  }
  #status .badge {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--secondary-background-color);
    color: var(--secondary-text-color);
  }
  #status .badge svg {
    width: 12px;
    height: 12px;
  }
  #status .badge.better {
    background: var(--tk-ok-tint);
    color: var(--tk-ok);
  }
  #status .badge.worse {
    background: var(--tk-watch-tint);
    color: var(--tk-watch);
  }
  #status .badge.outside {
    background: var(--tk-act-tint);
    color: var(--tk-act);
  }
  #status .key {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 6px;
    padding-top: 12px;
    border-top: 1px solid var(--divider-color);
    font-size: 12px;
    color: var(--secondary-text-color);
  }
  #status .key span:not(.badge) {
    margin-right: 10px;
  }
  #status .key .badge {
    width: 14px;
    height: 14px;
  }
  #status .key .badge svg {
    width: 9px;
    height: 9px;
  }
  #status .more {
    justify-self: start;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 4px 0;
    border: none;
    background: none;
    font: var(--tk-type-label);
    color: var(--tone);
    cursor: pointer;
  }
  #status .more svg {
    width: 14px;
    height: 14px;
  }
  #status .more svg.up {
    transform: rotate(180deg);
  }
  #status .more:focus-visible {
    outline: 2px solid var(--tk-accent);
    outline-offset: 2px;
  }
  @container (max-width: 760px) {
    #status {
      padding: var(--tk-space-4);
    }
    #status .panel {
      padding: var(--tk-space-4);
    }
  }
`;
