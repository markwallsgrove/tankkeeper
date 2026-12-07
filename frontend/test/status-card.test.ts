import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CHECKS_SHOWN, meterShare, valueTrend, whyRows } from "../src/status-card";
import type { Level, RuleReading, RuleResult } from "../src/types";

const level = fc.constantFrom<Level>("on_course", "watch", "act");
const value = fc.double({ min: 0, max: 100, noNaN: true });

function rule(name: string, at: Level, reading: RuleReading | null = null): RuleResult {
  return { rule: name, level: at, reason: `${name} reason`, action: null, reading };
}

function reading(bound: "max" | "min", at = 1, act = 4): RuleReading {
  return { value: at, unit: bound === "max" ? "ppm" : "", watch: 2, act, bound, day: "5 Dec" };
}

const rules = fc.array(
  fc.record({ rule: fc.string(), level }).map((item) => rule(item.rule, item.level)),
  { maxLength: 12 },
);

describe("valueTrend", () => {
  it("moves the way the value went, and is steady when it did not move", () => {
    fc.assert(
      fc.property(fc.option(value, { nil: null }), value, (before, after) => {
        const { move, tone } = valueTrend({ name: "kh", before, after }, undefined);
        if (before === null || before === after) {
          expect([move, tone]).toEqual(["same", "steady"]);
        } else {
          expect(move).toBe(after > before ? "up" : "down");
        }
      }),
    );
  });

  it("is outside the limit whenever its rule is at Act", () => {
    fc.assert(
      fc.property(fc.option(value, { nil: null }), value, (before, after) => {
        const act = rule("nitrite", "act", reading("max", after));
        expect(valueTrend({ name: "nitrite", before, after }, act).tone).toBe("outside");
      }),
    );
  });

  it("is better moving away from a rule's limit and worse moving towards it", () => {
    fc.assert(
      fc.property(
        value,
        value,
        fc.constantFrom<"max" | "min">("max", "min"),
        fc.constantFrom<Level>("on_course", "watch"),
        (before, after, bound, at) => {
          fc.pre(before !== after);
          const judged = rule("ph", at, reading(bound, after));
          const away = bound === "max" ? after < before : after > before;
          expect(valueTrend({ name: "ph", before, after }, judged).tone).toBe(
            away ? "better" : "worse",
          );
        },
      ),
    );
  });

  it("judges nitrate lower as better, and leaves KH unjudged", () => {
    expect(valueTrend({ name: "nitrate", before: 40, after: 20 }, undefined)).toEqual({
      move: "down",
      tone: "better",
    });
    expect(valueTrend({ name: "nitrate", before: 20, after: 40 }, undefined).tone).toBe("worse");
    expect(valueTrend({ name: "kh", before: 2, after: 1 }, undefined)).toEqual({
      move: "down",
      tone: "steady",
    });
  });
});

describe("whyRows", () => {
  it("never loses or invents a check: shown and hidden add up to every check", () => {
    fc.assert(
      fc.property(rules, fc.boolean(), (all, open) => {
        const { shown, hidden } = whyRows(all, open);
        expect(shown.length + hidden).toBe(all.length);
        expect(shown.every((item) => all.includes(item))).toBe(true);
        if (open) expect(hidden).toBe(0);
        const problems = all.filter((item) => item.level !== "on_course").length;
        expect(whyRows(all, open).problems).toBe(problems);
        expect(whyRows(all, open).toggles).toBe(
          problems > 0 ? problems < all.length : all.length > CHECKS_SHOWN,
        );
      }),
    );
  });

  it("lists the problems first, worst first, and only them while closed", () => {
    fc.assert(
      fc.property(rules, (all) => {
        const problems = all.filter((item) => item.level !== "on_course");
        fc.pre(problems.length > 0);
        const { shown } = whyRows(all, false);
        expect(shown).toHaveLength(problems.length);
        const order = shown.map((item) => (item.level === "act" ? 0 : 1));
        expect(order).toEqual([...order].sort());
        expect(whyRows(all, true).shown.slice(0, problems.length)).toEqual(shown);
      }),
    );
  });

  it("lists the first few checks while every check is on course", () => {
    const all = Array.from({ length: CHECKS_SHOWN + 2 }, (_, index) =>
      rule(`r${String(index)}`, "on_course"),
    );
    expect(whyRows(all, false)).toEqual({
      shown: all.slice(0, CHECKS_SHOWN),
      hidden: 2,
      problems: 0,
      toggles: true,
    });
  });
});

describe("meterShare", () => {
  it("is between 0 and 1 and grows with the value", () => {
    fc.assert(
      fc.property(value, value, fc.double({ min: 0, max: 50, noNaN: true }), (low, high, act) => {
        fc.pre(low <= high);
        const lower = meterShare(reading("max", low, act));
        const higher = meterShare(reading("max", high, act));
        expect(lower).toBeGreaterThanOrEqual(0);
        expect(higher).toBeLessThanOrEqual(1);
        expect(lower).toBeLessThanOrEqual(higher);
      }),
    );
  });

  it("is the value as a share of the Act limit", () => {
    expect(meterShare(reading("max", 1, 4))).toBe(0.25);
    expect(meterShare(reading("max", 5, 4))).toBe(1);
  });
});
