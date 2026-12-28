import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  FeedFlowError,
  WATCH_MS,
  countdown,
  dueIn,
  fedAtOf,
  forgetFedAt,
  initialState,
  rememberFedAt,
  step,
  takes,
  type FeedCommand,
  type FeedEvent,
  type FeedState,
} from "../src/feed-flow";
import type { MealToday } from "../src/types";

const FED = Date.UTC(2026, 11, 28, 19, 30);
const meal: MealToday = { meal: 1, time: "19:30", food: "Flakes", amount: "", outcome: null };

const event: fc.Arbitrary<FeedEvent> = fc.oneof(
  fc.integer({ min: 0, max: 3 * WATCH_MS }).map((at) => ({ kind: "feed" as const, now: FED + at })),
  fc.integer({ min: 0, max: 3 * WATCH_MS }).map((at) => ({ kind: "tick" as const, now: FED + at })),
  fc.constant<FeedEvent>({ kind: "dismiss" }),
  fc.constant<FeedEvent>({ kind: "reopen" }),
  fc.constantFrom<FeedEvent>(
    { kind: "answer", outcome: "eaten" },
    { kind: "answer", outcome: "food_left" },
  ),
  fc.constant<FeedEvent>({ kind: "skip" }),
);

/** Run events from due, skipping the ones a state does not take, as the view's buttons do. */
function run(events: FeedEvent[]): { states: FeedState[]; commands: FeedCommand[] } {
  let state: FeedState = { kind: "due" };
  const states: FeedState[] = [state];
  const commands: FeedCommand[] = [];
  for (const next of events) {
    if (!takes(state, next.kind)) continue;
    const result = step(state, next);
    state = result.state;
    states.push(state);
    commands.push(...result.commands);
  }
  return { states, commands };
}

describe("feed flow", () => {
  it("feeds, watches for the time, asks, then records the answer", () => {
    const fed = step({ kind: "due" }, { kind: "feed", now: FED });
    expect(fed).toEqual({
      state: { kind: "watching", fedAt: FED },
      commands: [{ kind: "remember", fedAt: FED }],
    });
    const early = step(fed.state, { kind: "tick", now: FED + WATCH_MS - 1 });
    expect(early.state).toEqual(fed.state);
    const up = step(fed.state, { kind: "tick", now: FED + WATCH_MS });
    expect(up.state).toEqual({ kind: "asking", fedAt: FED, open: true });
    const closed = step(up.state, { kind: "dismiss" });
    expect(closed.state).toEqual({ kind: "asking", fedAt: FED, open: false });
    expect(step(closed.state, { kind: "reopen" }).state).toEqual(up.state);
    expect(step(up.state, { kind: "answer", outcome: "food_left" })).toEqual({
      state: { kind: "done", outcome: "food_left" },
      commands: [{ kind: "record", outcome: "food_left" }],
    });
  });

  it("records a skip at once", () => {
    expect(step({ kind: "due" }, { kind: "skip" })).toEqual({
      state: { kind: "done", outcome: "skipped" },
      commands: [{ kind: "record", outcome: "skipped" }],
    });
  });

  it("refuses an event its state does not take", () => {
    expect(() => step({ kind: "watching", fedAt: FED }, { kind: "skip" })).toThrow(FeedFlowError);
    expect(() => step({ kind: "done", outcome: "eaten" }, { kind: "feed", now: FED })).toThrow(
      "A meal that is done can't take feed",
    );
  });

  it("throws exactly when a state does not take an event", () => {
    const state: fc.Arbitrary<FeedState> = fc.oneof(
      fc.constant<FeedState>({ kind: "due" }),
      fc.constant<FeedState>({ kind: "watching", fedAt: FED }),
      fc.boolean().map((open) => ({ kind: "asking" as const, fedAt: FED, open })),
      fc.constantFrom<FeedState>(
        { kind: "done", outcome: "eaten" },
        { kind: "done", outcome: "food_left" },
        { kind: "done", outcome: "skipped" },
      ),
    );
    fc.assert(
      fc.property(state, event, (from, next) => {
        if (takes(from, next.kind)) expect(() => step(from, next)).not.toThrow();
        else expect(() => step(from, next)).toThrow(FeedFlowError);
      }),
    );
  });

  it("records at most once, only on reaching done, and asks only after the watch", () => {
    fc.assert(
      fc.property(fc.array(event, { maxLength: 30 }), (events) => {
        const { states, commands } = run(events);
        const records = commands.filter((command) => command.kind === "record");
        const last = states.at(-1);
        expect(records.length).toBe(last?.kind === "done" ? 1 : 0);
        if (last?.kind === "done")
          expect(records[0]).toEqual({ kind: "record", outcome: last.outcome });
        expect(
          commands.filter((command) => command.kind === "remember").length,
        ).toBeLessThanOrEqual(1);
        const asked = states.findIndex((item) => item.kind === "asking");
        if (asked > 0) {
          const fedAt = (states[asked] as { fedAt: number }).fedAt;
          const tick = events
            .filter((item) => item.kind === "tick")
            .some((item) => item.now - fedAt >= WATCH_MS);
          expect(tick).toBe(true);
        }
      }),
    );
  });
});

describe("initial state", () => {
  it("is done once recorded, due when never fed, and asks once the watch is over", () => {
    expect(initialState({ ...meal, outcome: "eaten" }, FED, FED)).toEqual({
      kind: "done",
      outcome: "eaten",
    });
    expect(initialState(meal, undefined, FED)).toEqual({ kind: "due" });
    expect(initialState(meal, FED, FED + 1000)).toEqual({ kind: "watching", fedAt: FED });
    expect(initialState(meal, FED, FED + WATCH_MS)).toEqual({
      kind: "asking",
      fedAt: FED,
      open: true,
    });
  });
});

describe("times", () => {
  it("counts the watch down in minutes and seconds", () => {
    expect(countdown(FED, FED)).toBe("2:00");
    expect(countdown(FED, FED + 18_000)).toBe("1:42");
    expect(countdown(FED, FED + 3 * WATCH_MS)).toBe("0:00");
  });

  it("says how long until a meal", () => {
    expect(dueIn("19:30", 18 * 60 + 15)).toBe("1 h 15 min");
    expect(dueIn("19:30", 19 * 60)).toBe("30 min");
    expect(dueIn("19:30", 17 * 60 + 30)).toBe("2 h");
    expect(dueIn("19:30", 19 * 60 + 30)).toBeUndefined();
  });
});

describe("fed time in the browser", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("remembers and forgets when a meal was fed", () => {
    expect(fedAtOf("2026-12-28", 1)).toBeUndefined();
    rememberFedAt("2026-12-28", 1, FED);
    expect(fedAtOf("2026-12-28", 1)).toBe(FED);
    expect(fedAtOf("2026-12-29", 1)).toBeUndefined();
    forgetFedAt("2026-12-28", 1);
    expect(fedAtOf("2026-12-28", 1)).toBeUndefined();
  });

  it("carries on without storage", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("blocked");
      },
    });
    try {
      rememberFedAt("2026-12-28", 1, FED);
      forgetFedAt("2026-12-28", 1);
      expect(fedAtOf("2026-12-28", 1)).toBeUndefined();
    } finally {
      if (original !== undefined) Object.defineProperty(globalThis, "localStorage", original);
    }
  });
});
