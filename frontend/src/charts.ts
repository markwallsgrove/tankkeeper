import { html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";
import { addDays, zoned } from "./format";
import type { Level, LogEntry, RuleResult, Water } from "./types";

const DAY_MINUTES = 24 * 60;

export interface Point {
  time: number;
  value: number;
}

/** Readings of one value. Tank readings are joined by a line; tap readings are hollow points. */
export interface Series {
  name: string;
  colour: string;
  joined: boolean;
  points: Point[];
}

export interface Line {
  label: string;
  value: number;
  colour: string;
}

export interface Chart {
  series: Series[];
  lines: Line[];
  min: number;
  max: number;
}

/** One test value, charted on its own. */
export interface ParameterChart {
  key: TestValue;
  label: string;
  chart: Chart;
}

const WIDTH = 320;
const HEIGHT = 160;
const PAD = 24;
const COLOURS = {
  ammonia: "var(--warning-color, #f4b400)",
  nitrite: "var(--error-color, #db4437)",
  nitrate: "var(--info-color, #4285f4)",
  ph: "var(--primary-color, #03a9f4)",
  kh: "var(--success-color, #43a047)",
  gh: "var(--accent-color, #ff9800)",
  phosphate: "var(--state-icon-color, #44739e)",
  temperature_c: "var(--error-color, #db4437)",
};
const WATCH = COLOURS.ammonia;
const ACT = COLOURS.nitrite;
const REFERENCE = "var(--secondary-text-color, #727272)";

export type TestValue = keyof typeof COLOURS;

/** The values a test records, with their units. */
export const LABELS: Record<TestValue, string> = {
  ammonia: "Ammonia (ppm)",
  nitrite: "Nitrite (ppm)",
  nitrate: "Nitrate (mg/l)",
  ph: "pH",
  kh: "KH (dKH)",
  gh: "GH (dGH)",
  phosphate: "Phosphate (mg/l)",
  temperature_c: "Temperature (°C)",
};

/** A test value's name and unit apart, such as ["Ammonia", "ppm"]. pH has no unit. */
export function nameAndUnit(key: TestValue): [string, string] {
  const [name = "", unit = ""] = LABELS[key].split(/ \((.*)\)$/);
  return [name, unit];
}

/** The test values in the order they are charted. */
const TEST_VALUES: TestValue[] = [
  "ammonia",
  "nitrite",
  "nitrate",
  "ph",
  "kh",
  "gh",
  "phosphate",
  "temperature_c",
];

type WaterValue = "ph" | "kh" | "gh" | "nitrate" | "phosphate";

function series(log: LogEntry[], key: TestValue, name: string, source: "tank" | "tap"): Series {
  const points = log
    .filter(
      (entry) =>
        entry.kind === "test" &&
        (entry.source === "tap" ? "tap" : "tank") === source &&
        typeof entry.values?.[key] === "number",
    )
    .map((entry) => ({ time: Date.parse(entry.time), value: entry.values?.[key] ?? 0 }))
    .sort((a, b) => a.time - b.time);
  return { name, colour: COLOURS[key], joined: source === "tank", points };
}

/** Room above and below the readings and lines, as a share of their spread. */
const MARGIN = 0.1;

/** The scale fits the readings and the lines, with a margin, and never goes under zero. */
function chart(all: Series[], lines: Line[]): Chart {
  const values = [
    ...all.flatMap((item) => item.points.map((point) => point.value)),
    ...lines.map((line) => line.value),
  ];
  if (values.length === 0) return { series: all, lines, min: 0, max: 1 };
  const low = Math.min(...values);
  const high = Math.max(...values);
  const room = high > low ? (high - low) * MARGIN : Math.abs(high) * MARGIN || MARGIN;
  return { series: all, lines, min: Math.max(0, low - room), max: high + room };
}

/** A scale value, with at most two decimals. */
function tick(value: number): string {
  return String(Number(value.toFixed(2)));
}

/** A line for each of the named values that is set. */
function lines(values: [string, number | null | undefined, string][]): Line[] {
  return values.flatMap(([label, value, colour]) =>
    typeof value === "number" ? [{ label, value, colour }] : [],
  );
}

function limits(settings: Record<string, number>, watch: string, act: string): Line[] {
  return lines([
    ["Watch", settings[watch], WATCH],
    ["Act", settings[act], ACT],
  ]);
}

/** Ammonia, nitrite and nitrate over time, with the Watch and Act limits. Tap readings stay off the lines. */
export function cycleChart(log: LogEntry[], settings: Record<string, number>): Chart {
  const keys = [
    ["ammonia", "Ammonia"],
    ["nitrite", "Nitrite"],
    ["nitrate", "Nitrate"],
  ] as const;
  return chart(
    [
      ...keys.map(([key, name]) => series(log, key, name, "tank")),
      ...keys.map(([key, name]) => series(log, key, `Tap ${name.toLowerCase()}`, "tap")),
    ],
    limits(settings, "nitrogen_watch", "nitrogen_act"),
  );
}

/** A time span that several charts share, in milliseconds. */
export interface Span {
  start: number;
  end: number;
}

/** One value of the cycle, on its own scale, with its limit in words. */
export interface Lane extends ParameterChart {
  limit: string | null;
}

/**
 * Ammonia, nitrite and nitrate as lanes: each on its own scale, all on one time span, so a small value is not
 * flattened by a large one. The span is null while there are no readings.
 */
export function cycleLanes(
  log: LogEntry[],
  settings: Record<string, number>,
): { lanes: Lane[]; span: Span | null } {
  const keys = ["ammonia", "nitrite", "nitrate"] as const;
  const lanes = keys.map((key) => {
    const watch = settings.nitrogen_watch;
    const limit = key !== "nitrate" && watch !== undefined ? `Watch over ${String(watch)}` : null;
    return { ...parameterChart(log, key, settings, null, null), limit };
  });
  const times = lanes.flatMap((lane) =>
    lane.chart.series.flatMap((item) => item.points.map((point) => point.time)),
  );
  return {
    lanes,
    span: times.length === 0 ? null : { start: Math.min(...times), end: Math.max(...times) },
  };
}

function parameterLines(
  key: TestValue,
  settings: Record<string, number>,
  temperature: number | null,
  water: Water | null,
): Line[] {
  const tapWater = (value: WaterValue): Line[] => lines([["Tap water", water?.[value], REFERENCE]]);
  switch (key) {
    case "ammonia":
    case "nitrite":
      return limits(settings, "nitrogen_watch", "nitrogen_act");
    case "ph":
      return [...limits(settings, "ph_watch", "ph_act"), ...tapWater("ph")];
    case "temperature_c":
      return lines([["Target", temperature, REFERENCE]]);
    default:
      return tapWater(key);
  }
}

/**
 * One test value's chart: its tank and tap readings, with the rule limits, the tap water value or the target
 * temperature as lines.
 */
export function parameterChart(
  log: LogEntry[],
  key: TestValue,
  settings: Record<string, number>,
  temperature: number | null,
  water: Water | null,
): ParameterChart {
  const readings = [series(log, key, "Tank", "tank"), series(log, key, "Tap", "tap")];
  return {
    key,
    label: LABELS[key],
    chart: chart(readings, parameterLines(key, settings, temperature, water)),
  };
}

/** One test value at a glance: its latest tank reading, the level its rule gives and its tank readings. */
export interface TrendTile {
  key: TestValue;
  name: string;
  unit: string;
  value: number;
  /** The level of the value's rule, or null when no rule checks it. */
  level: Level | null;
  /** The limit of the value's level in words: Act at Act, else Watch. Null when no rule checks it. */
  limit: string | null;
  tests: number;
  points: Point[];
}

/** The limit of a value's rule in words, for Act when the value is at Act. The pH rule runs only while cycling, so only while it has a result. */
function ruleLimit(
  key: TestValue,
  level: Level | null,
  rules: RuleResult[],
  settings: Record<string, number>,
): string | null {
  const [name, step] = level === "act" ? ["Act", "act"] : ["Watch", "watch"];
  const limit = (setting: string, word: string): string | null => {
    const value = settings[`${setting}_${step}`];
    return value === undefined ? null : `${name} ${word} ${String(value)}`;
  };
  if (key === "ammonia" || key === "nitrite") return limit("nitrogen", "over");
  if (key === "ph" && rules.some((rule) => rule.rule === "ph")) return limit("ph", "under");
  return null;
}

/** A tile for each test value with tank readings, in the charted order. */
export function trendTiles(
  log: LogEntry[],
  rules: RuleResult[],
  settings: Record<string, number>,
): TrendTile[] {
  return TEST_VALUES.flatMap((key) => {
    const { points } = series(log, key, "Tank", "tank");
    const last = points.at(-1);
    if (last === undefined) return [];
    const [name, unit] = nameAndUnit(key);
    const level = rules.find((rule) => rule.rule === key)?.level ?? null;
    return [
      {
        key,
        name,
        unit,
        value: last.value,
        level,
        limit: ruleLimit(key, level, rules, settings),
        tests: points.length,
        points,
      },
    ];
  });
}

/** One reading of the latest test, with the same value from the test before it of the same water. */
export interface LatestReading {
  key: TestValue;
  name: string;
  unit: string;
  value: number;
  /** The value in the earlier test, or null when no earlier test has it. */
  previous: number | null;
  /** The level of the value's rule for a tank test, or null when no rule checks it. */
  level: Level | null;
}

export interface LatestTest {
  entry: LogEntry;
  readings: LatestReading[];
}

/** The newest test, its readings in the charted order and what each was before. Null before the first test. */
export function latestTest(log: LogEntry[], rules: RuleResult[]): LatestTest | null {
  const tests = log
    .filter((entry) => entry.kind === "test")
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const [entry, ...earlier] = tests;
  if (entry === undefined) return null;
  const tap = entry.source === "tap";
  const same = earlier.filter((test) => (test.source === "tap") === tap);
  const readings = TEST_VALUES.flatMap((key): LatestReading[] => {
    const value = entry.values?.[key];
    if (value === undefined) return [];
    const [name, unit] = nameAndUnit(key);
    const previous = same.find((test) => test.values?.[key] !== undefined)?.values?.[key] ?? null;
    const level = tap ? null : (rules.find((rule) => rule.rule === key)?.level ?? null);
    return [{ key, name, unit, value, previous, level }];
  });
  return { entry, readings };
}

const SPARK_WIDTH = 240;
const SPARK_HEIGHT = 44;
const SPARK_PAD = 4;

/** A tile's tank readings as a small line spaced by time, ending in a dot at the latest. The dot is a round cap that does not stretch with the line. */
export function renderSpark(tile: TrendTile): TemplateResult {
  const { points } = tile;
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const range = Math.max(...values) - low || 1;
  const first = points[0]?.time ?? 0;
  const span = (points.at(-1)?.time ?? 0) - first;
  const x = (index: number): number =>
    span === 0
      ? SPARK_WIDTH - SPARK_PAD
      : SPARK_PAD +
        (((points[index]?.time ?? first) - first) * (SPARK_WIDTH - 2 * SPARK_PAD)) / span;
  const y = (value: number): number =>
    SPARK_HEIGHT - SPARK_PAD - ((value - low) / range) * (SPARK_HEIGHT - 2 * SPARK_PAD);
  const last = points.length - 1;
  return html`<svg
    class="spark"
    viewBox="0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    ${
      points.length > 1
        ? svg`<polyline fill="none" points=${values.map((value, index) => `${String(x(index))},${String(y(value))}`).join(" ")}></polyline>`
        : nothing
    }
    <path class="dot" d="M${x(last)} ${y(values[last] ?? 0)}h0"></path>
  </svg>`;
}

/** A chart for each test value that has readings, and the labels of those that have none. */
export function parameterCharts(
  log: LogEntry[],
  settings: Record<string, number>,
  temperature: number | null,
  water: Water | null,
): { charts: ParameterChart[]; empty: string[] } {
  const charts: ParameterChart[] = [];
  const empty: string[] = [];
  for (const key of TEST_VALUES) {
    const found = parameterChart(log, key, settings, temperature, water);
    if (found.chart.series.every((item) => item.points.length === 0)) empty.push(found.label);
    else charts.push(found);
  }
  return { charts, empty };
}

/** A chart of the readings, over their own time span or one shared with other charts. */
export function renderChart(data: Chart, label: string, shared?: Span): TemplateResult {
  const times = data.series.flatMap((item) => item.points.map((point) => point.time));
  if (times.length === 0) return html`<p class="empty">No readings yet</p>`;
  const start = shared?.start ?? Math.min(...times);
  const span = (shared?.end ?? Math.max(...times)) - start;
  const range = data.max - data.min || 1;
  const x = (time: number): number =>
    span === 0 ? WIDTH / 2 : PAD + ((time - start) / span) * (WIDTH - 2 * PAD);
  const y = (value: number): number =>
    HEIGHT - PAD - ((value - data.min) / range) * (HEIGHT - 2 * PAD);
  return html`
    <svg viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label=${label} class="chart">
      <line class="axis" x1=${PAD} y1=${HEIGHT - PAD} x2=${WIDTH - PAD} y2=${HEIGHT - PAD}></line>
      <text class="tick" x="2" y=${y(data.max) + 4}>${tick(data.max)}</text>
      <text class="tick" x="2" y=${y(data.min) + 4}>${tick(data.min)}</text>
      ${data.lines.map(
        (line) =>
          svg`<line class="target" x1=${PAD} x2=${WIDTH - PAD} y1=${y(line.value)} y2=${y(line.value)}
            stroke=${line.colour}><title>${line.label} ${line.value}</title></line>
            <text class="line-label" x=${WIDTH - PAD} y=${y(line.value) - 2} text-anchor="end"
              fill=${line.colour}>${line.label} ${line.value}</text>`,
      )}
      ${data.series
        .filter((item) => item.points.length > 0)
        .map(
          (item) => svg`
          ${
            item.joined
              ? svg`<polyline fill="none" stroke=${item.colour}
                  points=${item.points.map((point) => `${String(x(point.time))},${String(y(point.value))}`).join(" ")}>
                </polyline>`
              : nothing
          }
          ${item.points.map(
            (point) =>
              svg`<circle class=${item.joined ? "solid" : "hollow"} cx=${x(point.time)} cy=${y(point.value)} r="3"
                stroke=${item.colour} fill=${item.joined ? item.colour : "none"}>
                <title>${item.name} ${point.value}</title></circle>`,
          )}`,
        )}
    </svg>
    <ul class="legend">
      ${data.series
        .filter((item) => item.points.length > 0)
        .map(
          (item) =>
            html`<li>
              ${
                item.joined
                  ? html`<span class="swatch" style="background:${item.colour}"></span>`
                  : html`<span class="swatch hollow" style="border-color:${item.colour}"></span>`
              }${item.name}
            </li>`,
        )}
      ${data.lines.map((line) => html`<li><span class="dash" style="border-color:${line.colour}"></span>${line.label}</li>`)}
    </ul>
  `;
}

export interface LightRow {
  day: string;
  segments: { start: number; end: number }[];
}

/** Each of the last days, with the parts of it a light was on, as fractions of the day. */
export function lightRows(
  periods: [string, string][],
  today: string,
  days: number,
  timeZone?: string,
): LightRow[] {
  const rows: LightRow[] = [];
  for (let back = days - 1; back >= 0; back--) {
    rows.push({ day: addDays(today, -back), segments: [] });
  }
  for (const [from, to] of periods) {
    const start = zoned(new Date(from), timeZone);
    const end = zoned(new Date(to), timeZone);
    for (const row of rows) {
      const first =
        start.day === row.day ? start.minutes / DAY_MINUTES : start.day < row.day ? 0 : null;
      const last = end.day === row.day ? end.minutes / DAY_MINUTES : end.day > row.day ? 1 : null;
      if (first !== null && last !== null && last > first)
        row.segments.push({ start: first, end: last });
    }
  }
  return rows;
}

export function renderLightChart(rows: LightRow[]): SVGTemplateResult {
  const rowHeight = 6;
  const height = rows.length * rowHeight;
  return svg`
    <svg viewBox="0 0 ${WIDTH} ${height}" role="img" class="chart light"
      aria-label=${`Light on and off, last ${String(rows.length)} days`}>
      ${rows.map(
        (row, index) => svg`
          <rect class="off" x="0" y=${index * rowHeight} width=${WIDTH} height=${rowHeight - 1}></rect>
          ${row.segments.map(
            (segment) =>
              svg`<rect class="on" x=${segment.start * WIDTH} y=${index * rowHeight}
                width=${(segment.end - segment.start) * WIDTH} height=${rowHeight - 1}>
                <title>${row.day}</title></rect>`,
          )}`,
      )}
    </svg>`;
}
