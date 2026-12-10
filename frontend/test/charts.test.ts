import { render } from "lit";
import { describe, expect, it } from "vitest";
import {
  cycleChart,
  cycleLanes,
  latestTest,
  lightRows,
  parameterCharts,
  renderChart,
  renderLightChart,
  renderSpark,
  trendTiles,
} from "../src/charts";
import type { LogEntry, RuleResult } from "../src/types";

const log: LogEntry[] = [
  {
    id: "4",
    kind: "test",
    time: "2026-11-26T13:00:00+00:00",
    source: "tap",
    values: { ammonia: 0.2 },
  },
  {
    id: "3b",
    kind: "test",
    time: "2026-11-26T12:00:00+00:00",
    source: "tank",
    values: { temperature_c: 24.5 },
  },
  { id: "3", kind: "test", time: "2026-11-26T12:00:00+00:00", source: "tap", values: { ph: 7.6 } },
  {
    id: "2",
    kind: "test",
    time: "2026-11-25T12:00:00+00:00",
    source: "tank",
    values: { ammonia: 1, ph: 7.2, kh: 4 },
  },
  {
    id: "1",
    kind: "test",
    time: "2026-11-24T12:00:00+00:00",
    source: "tank",
    values: { ammonia: 2, nitrite: 0.5 },
  },
  { id: "0", kind: "dose", time: "2026-11-24T12:00:00+00:00", product: "Easy Green", amount_ml: 1 },
];

describe("cycleChart", () => {
  it("plots ammonia, nitrite and nitrate in time order with the rule limits", () => {
    const chart = cycleChart(log, { nitrogen_watch: 2, nitrogen_act: 4 });

    expect(
      chart.series.map((series) => [series.name, series.points.map((point) => point.value)]),
    ).toEqual([
      ["Ammonia", [2, 1]],
      ["Nitrite", [0.5]],
      ["Nitrate", []],
      ["Tap ammonia", [0.2]],
      ["Tap nitrite", []],
      ["Tap nitrate", []],
    ]);
    expect(chart.lines.map((line) => [line.label, line.value])).toEqual([
      ["Watch", 2],
      ["Act", 4],
    ]);
    expect(chart.min).toBe(0);
    expect(chart.max).toBeCloseTo(4.38);
  });

  it("fits the scale to the readings and the lines, with a little room, never under zero", () => {
    const ph = parameterCharts(log, { ph_watch: 6.8, ph_act: 6.4 }, null, { ph: 7.4 }).charts.find(
      (item) => item.key === "ph",
    );

    expect(ph?.chart.min).toBeCloseTo(6.28);
    expect(ph?.chart.max).toBeCloseTo(7.72);
  });

  it("gives one flat value room above and below", () => {
    const kh = parameterCharts(log, {}, null, null).charts.find((item) => item.key === "kh");

    expect(kh?.chart.min).toBeCloseTo(3.6);
    expect(kh?.chart.max).toBeCloseTo(4.4);
  });

  it("keeps tap readings out of the tank lines", () => {
    const chart = cycleChart(log, {});

    expect(chart.series.map((series) => [series.name, series.joined])).toEqual([
      ["Ammonia", true],
      ["Nitrite", true],
      ["Nitrate", true],
      ["Tap ammonia", false],
      ["Tap nitrite", false],
      ["Tap nitrate", false],
    ]);
  });
});

describe("cycleLanes", () => {
  it("gives ammonia, nitrite and nitrate a lane each, with its own scale", () => {
    const { lanes } = cycleLanes(log, {});

    expect(lanes.map((lane) => [lane.key, lane.label])).toEqual([
      ["ammonia", "Ammonia (ppm)"],
      ["nitrite", "Nitrite (ppm)"],
      ["nitrate", "Nitrate (mg/l)"],
    ]);
    const [ammonia, nitrite] = lanes;
    expect(ammonia?.chart.max).toBeCloseTo(2.18);
    expect(nitrite?.chart.max).toBeCloseTo(0.55);
    expect(
      ammonia?.chart.series.map((series) => [series.joined, series.points.map((p) => p.value)]),
    ).toEqual([
      [true, [2, 1]],
      [false, [0.2]],
    ]);
  });

  it("shares one time span across the lanes", () => {
    expect(cycleLanes(log, {}).span).toEqual({
      start: Date.parse("2026-11-24T12:00:00+00:00"),
      end: Date.parse("2026-11-26T13:00:00+00:00"),
    });
    expect(cycleLanes([], {}).span).toBeNull();
  });

  it("says each lane's limit in words", () => {
    const { lanes } = cycleLanes(log, { nitrogen_watch: 2, nitrogen_act: 4 });

    expect(lanes.map((lane) => lane.limit)).toEqual(["Watch over 2", "Watch over 2", null]);
    expect(cycleLanes(log, {}).lanes.map((lane) => lane.limit)).toEqual([null, null, null]);
  });
});

describe("parameterCharts", () => {
  const settings = { nitrogen_watch: 0.25, nitrogen_act: 1, ph_watch: 6.8, ph_act: 6.4 };
  const water = { ph: 7.4, kh: 5, gh: null, nitrate: 10, phosphate: 0.1 };

  it("charts each parameter that has readings, in a fixed order, with units", () => {
    const { charts, empty } = parameterCharts(log, settings, 25, water);

    expect(charts.map((item) => item.label)).toEqual([
      "Ammonia (ppm)",
      "Nitrite (ppm)",
      "pH",
      "KH (dKH)",
      "Temperature (°C)",
    ]);
    expect(empty).toEqual(["Nitrate (mg/l)", "GH (dGH)", "Phosphate (mg/l)"]);
  });

  it("puts tank readings on a line and tap readings in a separate hollow series", () => {
    const ph = parameterCharts(log, settings, 25, water).charts.find((item) => item.key === "ph");

    expect(
      ph?.chart.series.map((series) => [
        series.name,
        series.joined,
        series.points.map((point) => point.value),
      ]),
    ).toEqual([
      ["Tank", true, [7.2]],
      ["Tap", false, [7.6]],
    ]);
  });

  it("draws the limits, the tap water values and the target temperature", () => {
    const lines = (key: string): [string, number][] =>
      parameterCharts(log, settings, 25, water)
        .charts.find((item) => item.key === key)
        ?.chart.lines.map((line) => [line.label, line.value]) ?? [];

    expect(lines("ammonia")).toEqual([
      ["Watch", 0.25],
      ["Act", 1],
    ]);
    expect(lines("nitrite")).toEqual([
      ["Watch", 0.25],
      ["Act", 1],
    ]);
    expect(lines("ph")).toEqual([
      ["Watch", 6.8],
      ["Act", 6.4],
      ["Tap water", 7.4],
    ]);
    expect(lines("kh")).toEqual([["Tap water", 5]]);
    expect(lines("temperature_c")).toEqual([["Target", 25]]);
  });

  it("draws the tap water nitrate and phosphate, and no line for an unknown value", () => {
    const more: LogEntry[] = [
      {
        id: "5",
        kind: "test",
        time: "2026-11-27T12:00:00+00:00",
        source: "tank",
        values: { nitrate: 20, phosphate: 0.5, gh: 6 },
      },
    ];
    const charts = parameterCharts(more, {}, null, water).charts;
    const lines = (key: string): string[] =>
      charts.find((item) => item.key === key)?.chart.lines.map((line) => line.label) ?? [];

    expect(lines("nitrate")).toEqual(["Tap water"]);
    expect(lines("phosphate")).toEqual(["Tap water"]);
    expect(lines("gh")).toEqual([]);
  });

  it("draws no lines without rules, water values or a target", () => {
    const charts = parameterCharts(log, {}, null, null).charts;

    expect(charts.flatMap((item) => item.chart.lines)).toEqual([]);
  });
});

describe("renderChart", () => {
  it("joins tank readings with a line and leaves tap readings as hollow points", () => {
    const host = document.createElement("div");
    const ph = parameterCharts(log, {}, null, { ph: 7.4 }).charts.find((item) => item.key === "ph");
    if (ph === undefined) throw new Error("No pH chart");
    render(renderChart(ph.chart, ph.label), host);

    expect(host.querySelector("svg")?.getAttribute("aria-label")).toBe("pH");
    expect(host.querySelectorAll("polyline").length).toBe(1);
    expect(host.querySelectorAll("circle.hollow").length).toBe(1);
    expect(host.querySelectorAll("circle.solid").length).toBe(1);
    expect(host.querySelectorAll("line.target").length).toBe(1);
    expect(host.querySelectorAll(".legend .swatch.hollow").length).toBe(1);
    expect(host.textContent).toContain("Tap water");
  });

  it("labels each guidance line with its value, and rounds the scale", () => {
    const host = document.createElement("div");
    const ph = parameterCharts(log, { ph_watch: 6.8, ph_act: 6.4 }, null, { ph: 7.4 }).charts.find(
      (item) => item.key === "ph",
    );
    if (ph === undefined) throw new Error("No pH chart");
    render(renderChart(ph.chart, ph.label), host);

    expect([...host.querySelectorAll("text.line-label")].map((text) => text.textContent)).toEqual([
      "Watch 6.8",
      "Act 6.4",
      "Tap water 7.4",
    ]);
    expect([...host.querySelectorAll("text.tick")].map((text) => text.textContent)).toEqual([
      "7.72",
      "6.28",
    ]);
  });

  it("says when there are no readings", () => {
    const host = document.createElement("div");
    render(renderChart(cycleChart([], {}), "Cycle"), host);

    expect(host.textContent).toContain("No readings yet");
    expect(host.querySelector("svg")).toBeNull();
  });

  it("places readings on a shared time span", () => {
    const host = document.createElement("div");
    const { lanes, span } = cycleLanes(log, {});
    const nitrite = lanes.find((lane) => lane.key === "nitrite");
    if (nitrite === undefined || span === null) throw new Error("No nitrite lane");
    render(renderChart(nitrite.chart, nitrite.label, span), host);

    expect(host.querySelector("circle")?.getAttribute("cx")).toBe("24");
  });

  it("draws one reading in the middle", () => {
    const host = document.createElement("div");
    const one = log.filter((entry) => entry.id === "1");
    render(renderChart(cycleChart(one, {}), "Cycle"), host);

    expect(host.querySelectorAll("circle").length).toBe(2);
  });
});

describe("lightRows", () => {
  it("splits on periods into days, newest last", () => {
    const rows = lightRows(
      [
        ["2026-11-25T20:00:00", "2026-11-26T02:00:00"],
        ["2026-11-26T12:00:00", "2026-11-26T18:00:00"],
      ],
      "2026-11-26",
      2,
    );

    expect(rows).toEqual([
      { day: "2026-11-25", segments: [{ start: 20 / 24, end: 1 }] },
      {
        day: "2026-11-26",
        segments: [
          { start: 0, end: 2 / 24 },
          { start: 0.5, end: 0.75 },
        ],
      },
    ]);
  });

  it("splits the days in Home Assistant's time zone", () => {
    const rows = lightRows(
      [["2026-11-26T08:00:00Z", "2026-11-26T12:00:00Z"]],
      "2026-11-26",
      1,
      "America/New_York",
    );

    expect(rows).toEqual([{ day: "2026-11-26", segments: [{ start: 3 / 24, end: 7 / 24 }] }]);
  });

  it("renders a bar for every on period", () => {
    const host = document.createElement("div");
    render(
      renderLightChart(
        lightRows([["2026-11-26T12:00:00", "2026-11-26T18:00:00"]], "2026-11-26", 30),
      ),
      host,
    );

    expect(host.querySelectorAll("rect.on").length).toBe(1);
    expect(host.querySelector("svg")?.getAttribute("aria-label")).toBe(
      "Light on and off, last 30 days",
    );
  });
});

describe("trendTiles", () => {
  const rules: RuleResult[] = [
    { rule: "ammonia", level: "watch", reason: "", action: null, reading: null },
    { rule: "ph", level: "on_course", reason: "", action: null, reading: null },
  ];
  const settings = { nitrogen_watch: 2, nitrogen_act: 4, ph_watch: 7, ph_act: 6.4 };

  it("has a tile for each value with tank readings, with the latest tank value and the rule level", () => {
    const tiles = trendTiles(log, rules, settings);

    expect(
      tiles.map((tile) => [
        tile.key,
        tile.name,
        tile.unit,
        tile.value,
        tile.level,
        tile.limit,
        tile.tests,
      ]),
    ).toEqual([
      ["ammonia", "Ammonia", "ppm", 1, "watch", "Watch over 2", 2],
      ["nitrite", "Nitrite", "ppm", 0.5, null, "Watch over 2", 1],
      ["ph", "pH", "", 7.2, "on_course", "Watch under 7", 1],
      ["kh", "KH", "dKH", 4, null, null, 1],
      ["temperature_c", "Temperature", "°C", 24.5, null, null, 1],
    ]);
    expect(tiles[0]?.points.map((point) => point.value)).toEqual([2, 1]);
  });

  it("shows the Act limit when the value is at Act", () => {
    const act = [
      { rule: "ammonia", level: "act" as const, reason: "", action: null, reading: null },
    ];

    expect(trendTiles(log, act, settings).find((tile) => tile.key === "ammonia")?.limit).toBe(
      "Act over 4",
    );
  });

  it("shows no pH limit while no pH rule runs, as it runs only while cycling", () => {
    const ph = trendTiles(log, [], settings).find((tile) => tile.key === "ph");

    expect(ph?.limit).toBeNull();
    expect(ph?.level).toBeNull();
  });
});

describe("renderSpark", () => {
  function spark(values: number[], days = values.map((_, index) => index)): Element {
    const tile = trendTiles(
      values.map((value, index) => ({
        id: String(index),
        kind: "test",
        time: `2026-11-${String(10 + (days[index] ?? 0))}T12:00:00+00:00`,
        source: "tank",
        values: { kh: value },
      })),
      [],
      {},
    )[0];
    if (tile === undefined) throw new Error("no tile");
    const host = document.createElement("div");
    render(renderSpark(tile), host);
    return host;
  }

  it("draws the readings as a line ending in a dot", () => {
    const host = spark([3, 5, 4]);

    expect(host.querySelector("polyline")?.getAttribute("points")?.split(" ").length).toBe(3);
    expect(host.querySelectorAll("circle").length).toBe(0);
    expect(host.querySelectorAll(".dot").length).toBe(1);
    expect(host.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("draws one reading as a dot alone", () => {
    const host = spark([3]);

    expect(host.querySelector("polyline")).toBeNull();
    expect(host.querySelectorAll(".dot").length).toBe(1);
  });

  it("spaces the readings by their time", () => {
    const xs = (host: Element): number[] =>
      (host.querySelector("polyline")?.getAttribute("points") ?? "")
        .split(" ")
        .map((point) => Number(point.split(",")[0]));
    const [first = 0, middle = 0, last = 0] = xs(spark([3, 5, 4], [0, 1, 9]));

    expect((middle - first) / (last - first)).toBeCloseTo(1 / 9);
  });
});

describe("latestTest", () => {
  const rules: RuleResult[] = [
    { rule: "ammonia", level: "act", reason: "", action: null, reading: null },
  ];

  it("has none before the first test", () => {
    expect(latestTest([{ id: "d", kind: "dose", time: "2026-11-26T08:00:00+00:00" }], rules)).toBe(
      null,
    );
  });

  it("compares each reading with the newest earlier test of the same water that has it", () => {
    const entries: LogEntry[] = [
      {
        id: "old",
        kind: "test",
        time: "2026-11-20T08:00:00+00:00",
        values: { ammonia: 1, ph: 7.4 },
      },
      {
        id: "tap",
        kind: "test",
        time: "2026-11-25T08:00:00+00:00",
        source: "tap",
        values: { ph: 8 },
      },
      {
        id: "new",
        kind: "test",
        time: "2026-11-26T08:00:00+00:00",
        values: { ph: 7.4, ammonia: 0.5, kh: 4 },
      },
      {
        id: "mid",
        kind: "test",
        time: "2026-11-24T08:00:00+00:00",
        source: "tank",
        values: { ammonia: 2 },
      },
    ];

    const latest = latestTest(entries, rules);

    expect(latest?.entry.id).toBe("new");
    expect(
      latest?.readings.map((reading) => [
        reading.key,
        reading.name,
        reading.unit,
        reading.value,
        reading.previous,
        reading.level,
      ]),
    ).toEqual([
      ["ammonia", "Ammonia", "ppm", 0.5, 2, "act"],
      ["ph", "pH", "", 7.4, 7.4, null],
      ["kh", "KH", "dKH", 4, null, null],
    ]);
  });

  it("gives a tap test no rule levels, as the rules check the tank", () => {
    const entries: LogEntry[] = [
      {
        id: "tap",
        kind: "test",
        time: "2026-11-26T08:00:00+00:00",
        source: "tap",
        values: { ammonia: 1 },
      },
      { id: "tank", kind: "test", time: "2026-11-25T08:00:00+00:00", values: { ammonia: 3 } },
    ];

    expect(latestTest(entries, rules)?.readings).toEqual([
      { key: "ammonia", name: "Ammonia", unit: "ppm", value: 1, previous: null, level: null },
    ]);
  });
});
