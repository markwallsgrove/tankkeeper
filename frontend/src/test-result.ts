import type { ClaudeSettings, Proposal, Review } from "./types";

/** How often the dialog asks whether Claude's review of the test is ready. */
export const POLL_MS = 3_000;
/** How long the dialog waits for the review: the short wait, then Claude's time to answer, and some room. */
export const LATE_MS = 4 * 60_000;

/** Claude's review of a test: the review, the write-up kept on the log entry and the plan changes it made. */
export interface ReviewFound {
  review: Review;
  writeUp: string | null;
  changes: Proposal[];
}

/**
 * Where the review of a just-recorded test stands.
 * off: tests start no review. waiting: since a time, in milliseconds since the epoch. late: it did not come in time.
 */
export type ResultState =
  | { kind: "off" }
  | { kind: "waiting"; since: number }
  | { kind: "late" }
  | ({ kind: "ready" } & ReviewFound);

/** The state when the dialog opens: waiting for the review, or off when a test starts none. */
export function startState(settings: Pick<ClaudeSettings, "review_on">, now: number): ResultState {
  return settings.review_on.includes("test") ? { kind: "waiting", since: now } : { kind: "off" };
}

/** The state after asking: ready once the review is found, late once the wait is over. */
export function polled(
  state: ResultState,
  found: ReviewFound | undefined,
  now: number,
): ResultState {
  if (state.kind === "ready" && found !== undefined) return { kind: "ready", ...found };
  if (state.kind !== "waiting") return state;
  if (found !== undefined) return { kind: "ready", ...found };
  return now - state.since >= LATE_MS ? { kind: "late" } : state;
}

/** The review of a test, by the test's log id. */
export function reviewOf(reviews: readonly Review[], testId: string): Review | undefined {
  return reviews.find((review) => review.test_id === testId);
}

/** The review's plan changes: the ones waiting for the owner first, then the ones that applied themselves. */
export function changesOf(review: Review, proposals: readonly Proposal[]): Proposal[] {
  return [...review.proposal_ids, ...review.applied_ids].flatMap((id) => {
    const found = proposals.find((proposal) => proposal.proposal_id === id);
    return found === undefined ? [] : [found];
  });
}

/** What the owner did here with a change that applied itself. */
export type Decision = "kept" | "undone";

/**
 * Where a plan change stands, and so which buttons it has.
 * proposed: Apply or Reject. applied: Keep or Undo. The rest are done.
 */
export type ChangeState = "proposed" | "applied" | "kept" | "undone" | "rejected" | "closed";

export function changeState(proposal: Proposal, decision: Decision | undefined): ChangeState {
  if (proposal.state === "pending") return "proposed";
  if (proposal.state === "rejected") return "rejected";
  if (proposal.state !== "applied") return "closed";
  return decision ?? "applied";
}

/** What Claude said about the test: its write-up, else its comment, else why it said nothing. */
export function reviewText(found: ReviewFound): { text: string; said: boolean } {
  const said = found.writeUp ?? found.review.comment;
  if (said !== null && said !== "") return { text: said, said: true };
  return { text: found.review.note ?? "Claude was not asked about this test.", said: false };
}
