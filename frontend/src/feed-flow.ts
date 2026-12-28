import type { MealOutcome, MealToday } from "./types";

/** How long to watch the fish eat before asking whether they ate it all: a meal is what they eat in this time. */
export const WATCH_MINUTES = 2;
export const WATCH_MS = WATCH_MINUTES * 60_000;

/** Where a meal of today stands. Times are milliseconds since the epoch. */
export type FeedState =
  | { kind: "due" }
  | { kind: "watching"; fedAt: number }
  | { kind: "asking"; fedAt: number; open: boolean }
  | { kind: "done"; outcome: MealOutcome };

export type Answer = Exclude<MealOutcome, "skipped">;

export type FeedEvent =
  | { kind: "feed"; now: number }
  | { kind: "tick"; now: number }
  | { kind: "dismiss" }
  | { kind: "reopen" }
  | { kind: "answer"; outcome: Answer }
  | { kind: "skip" };

/** What the view does after a step: remember or forget when the meal was fed, and record the outcome. */
export type FeedCommand =
  { kind: "remember"; fedAt: number } | { kind: "record"; outcome: MealOutcome };

export interface FeedStep {
  state: FeedState;
  commands: FeedCommand[];
}

/** An event the state does not take, such as Skip after Feed. */
export class FeedFlowError extends Error {
  constructor(
    readonly state: FeedState["kind"],
    readonly event: FeedEvent["kind"],
  ) {
    super(`A meal that is ${state} can't take ${event}`);
    this.name = "FeedFlowError";
  }
}

type Transitions = {
  [S in FeedState["kind"]]: {
    [E in FeedEvent["kind"]]?: (
      state: Extract<FeedState, { kind: S }>,
      event: Extract<FeedEvent, { kind: E }>,
    ) => FeedStep;
  };
};

const stay = (state: FeedState): FeedStep => ({ state, commands: [] });
const answered = (outcome: MealOutcome): FeedStep => ({
  state: { kind: "done", outcome },
  commands: [{ kind: "record", outcome }],
});

/** Due: Feed starts the watch, Skip records the skip. Watching: ticks until the time is up, then ask. */
const TRANSITIONS: Transitions = {
  due: {
    feed: (_, event) => ({
      state: { kind: "watching", fedAt: event.now },
      commands: [{ kind: "remember", fedAt: event.now }],
    }),
    tick: stay,
    skip: () => answered("skipped"),
  },
  watching: {
    tick: (state, event) =>
      event.now - state.fedAt >= WATCH_MS
        ? stay({ kind: "asking", fedAt: state.fedAt, open: true })
        : stay(state),
    answer: (_, event) => answered(event.outcome),
  },
  asking: {
    tick: stay,
    dismiss: (state) => stay({ ...state, open: false }),
    reopen: (state) => stay({ ...state, open: true }),
    answer: (_, event) => answered(event.outcome),
  },
  done: {
    tick: stay,
  },
};

/** The next state of a meal and what to do, or a FeedFlowError for an event its state does not take. */
export function step(state: FeedState, event: FeedEvent): FeedStep {
  const transitions = TRANSITIONS[state.kind] as Record<
    string,
    ((state: FeedState, event: FeedEvent) => FeedStep) | undefined
  >;
  const transition = transitions[event.kind];
  if (transition === undefined) throw new FeedFlowError(state.kind, event.kind);
  return transition(state, event);
}

/** Whether a state takes an event of a kind. */
export function takes(state: FeedState, event: FeedEvent["kind"]): boolean {
  return event in TRANSITIONS[state.kind];
}

/** Where a meal stands when the view loads: recorded, being watched since it was fed, or due. */
export function initialState(meal: MealToday, fedAt: number | undefined, now: number): FeedState {
  if (meal.outcome !== null) return { kind: "done", outcome: meal.outcome };
  if (fedAt === undefined) return { kind: "due" };
  return step({ kind: "watching", fedAt }, { kind: "tick", now }).state;
}

/** The countdown of a watch, such as 1:42. */
export function countdown(fedAt: number, now: number): string {
  const left = Math.max(0, Math.ceil((fedAt + WATCH_MS - now) / 1000));
  return `${String(Math.floor(left / 60))}:${String(left % 60).padStart(2, "0")}`;
}

/** How long from a time of day, in minutes since midnight, until a meal's HH:MM, such as 1 h 15 min; undefined once it has come. */
export function dueIn(time: string, now: number): string | undefined {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  const left = hours * 60 + minutes - now;
  if (left <= 0) return undefined;
  const h = Math.floor(left / 60);
  const m = left % 60;
  if (h === 0) return `${String(m)} min`;
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`;
}

const STORE_PREFIX = "tankkeeper.fed";

function storeKey(day: string, meal: number): string {
  return `${STORE_PREFIX}.${day}.${String(meal)}`;
}

/** When a meal was fed, kept in the browser so a reload carries on the watch. Storage can be missing or blocked. */
export function fedAtOf(day: string, meal: number): number | undefined {
  try {
    const value = Number(localStorage.getItem(storeKey(day, meal)));
    return Number.isFinite(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export function rememberFedAt(day: string, meal: number, fedAt: number): void {
  try {
    localStorage.setItem(storeKey(day, meal), String(fedAt));
  } catch {
    // The watch still runs; a reload starts the meal as due again.
  }
}

export function forgetFedAt(day: string, meal: number): void {
  try {
    localStorage.removeItem(storeKey(day, meal));
  } catch {
    // Nothing was kept.
  }
}
