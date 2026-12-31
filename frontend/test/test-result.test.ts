import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { TankkeeperApi } from "../src/api";
import {
  LATE_MS,
  changeState,
  changesOf,
  polled,
  reviewOf,
  reviewText,
  startState,
  type ResultState,
  type ReviewFound,
} from "../src/test-result";
import "../src/tk-test-result";
import type { TkTestResult } from "../src/tk-test-result";
import type { Proposal, RecordedTest, Review } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const START = Date.UTC(2026, 11, 31, 19, 24);

const REVIEW: Review = {
  id: "r1",
  time: "2026-12-31T19:24:05+00:00",
  triggers: ["test"],
  level: "watch",
  result: "Watch: Nitrite 0.8 ppm.",
  asked: true,
  comment: "Rising again.",
  note: null,
  proposal_ids: ["p1"],
  applied_ids: ["p2"],
  test_id: "t1",
};

function proposal(id: string, state: string, extra: Partial<Proposal> = {}): Proposal {
  return {
    proposal_id: id,
    state,
    created: "2026-12-31T19:24:05+00:00",
    source: "review",
    summary: `Change ${id}`,
    reason: `Because ${id}`,
    changes: [],
    batch: false,
    ...extra,
  };
}

const FOUND: ReviewFound = { review: REVIEW, writeUp: "Not ready for fish yet.", changes: [] };

const state: fc.Arbitrary<ResultState> = fc.oneof(
  fc.constant<ResultState>({ kind: "off" }),
  fc.constant<ResultState>({ kind: "late" }),
  fc
    .integer({ min: 0, max: LATE_MS })
    .map((at) => ({ kind: "waiting" as const, since: START + at })),
  fc.constant<ResultState>({ kind: "ready", ...FOUND }),
);

describe("the result of a test", () => {
  it("waits for a review only when tests start one", () => {
    expect(startState({ review_on: ["test", "task"] }, START)).toEqual({
      kind: "waiting",
      since: START,
    });
    expect(startState({ review_on: ["task"] }, START)).toEqual({ kind: "off" });
  });

  it("is ready once the review is found, and late only after the wait", () => {
    const waiting: ResultState = { kind: "waiting", since: START };
    expect(polled(waiting, FOUND, START + 1)).toEqual({ kind: "ready", ...FOUND });
    expect(polled(waiting, undefined, START + LATE_MS - 1)).toBe(waiting);
    expect(polled(waiting, undefined, START + LATE_MS)).toEqual({ kind: "late" });
  });

  it("never leaves off or late, and a found review always gives ready from waiting or ready", () => {
    fc.assert(
      fc.property(
        state,
        fc.boolean(),
        fc.integer({ min: 0, max: 2 * LATE_MS }),
        (from, found, at) => {
          const next = polled(from, found ? FOUND : undefined, START + at);
          if (from.kind === "off" || from.kind === "late") expect(next).toBe(from);
          else if (found) expect(next).toEqual({ kind: "ready", ...FOUND });
          else expect(["waiting", "late", "ready"]).toContain(next.kind);
        },
      ),
    );
  });

  it("finds the review of the test and its changes, waiting ones first", () => {
    const other = { ...REVIEW, id: "r0", test_id: null };
    expect(reviewOf([other, REVIEW], "t1")).toBe(REVIEW);
    expect(reviewOf([other], "t1")).toBeUndefined();
    const changes = changesOf({ ...REVIEW, applied_ids: ["p2", "gone"] }, [
      proposal("p2", "applied"),
      proposal("p9", "pending"),
      proposal("p1", "pending"),
    ]);
    expect(changes.map((change) => change.proposal_id)).toEqual(["p1", "p2"]);
  });

  it("gives each change the buttons its state needs", () => {
    expect(changeState(proposal("p", "pending"), undefined)).toBe("proposed");
    expect(changeState(proposal("p", "applied"), undefined)).toBe("applied");
    expect(changeState(proposal("p", "applied"), "kept")).toBe("kept");
    expect(changeState(proposal("p", "applied"), "undone")).toBe("undone");
    expect(changeState(proposal("p", "rejected"), undefined)).toBe("rejected");
    expect(changeState(proposal("p", "expired"), undefined)).toBe("closed");
  });

  it("shows the write-up, else the comment, else why Claude said nothing", () => {
    expect(reviewText(FOUND)).toEqual({ text: "Not ready for fish yet.", said: true });
    expect(reviewText({ ...FOUND, writeUp: null })).toEqual({ text: "Rising again.", said: true });
    const quiet = {
      ...REVIEW,
      asked: false,
      comment: null,
      note: "No comment: the daily cap of 1 is reached.",
    };
    expect(reviewText({ ...FOUND, review: quiet, writeUp: null })).toEqual({
      text: "No comment: the daily cap of 1 is reached.",
      said: false,
    });
    expect(reviewText({ ...FOUND, review: { ...quiet, note: null }, writeUp: null }).said).toBe(
      false,
    );
  });
});

const RECORDED: RecordedTest = {
  record_id: "t1",
  history_id: "h1",
  status: {
    status: "watch",
    checked: "2026-12-31T19:24:00+00:00",
    rules: [],
    check_in: null,
    stage: null,
    settings: {},
  },
  check_in: {
    time: "2026-12-31T19:24:00+00:00",
    before: "on_course",
    after: "watch",
    values: [{ name: "nitrite", before: 0.7, after: 0.8 }],
    rules: [],
  },
};

function connection(reviews: Review[] = []): FakeConnection {
  return new FakeConnection()
    .on("get_claude", { review_on: ["test"] })
    .on("get_reviews", () => ({ reviews }))
    .on("get_log", {
      entries: [
        {
          id: "t1",
          kind: "test",
          time: RECORDED.check_in?.time,
          review: "Not ready for fish yet.",
        },
      ],
    })
    .on("list_proposals", {
      proposals: [proposal("p1", "pending"), proposal("p2", "applied", { history_id: "h2" })],
    })
    .on("accept_proposal", { state: "applied" })
    .on("reject_proposal", { state: "rejected" })
    .on("undo_change", { applied: true });
}

async function open(conn: FakeConnection, recorded = RECORDED): Promise<TkTestResult> {
  const element = mount<TkTestResult>("tk-test-result", {
    api: new TankkeeperApi(conn, "UTC"),
    recorded,
    pollMs: 1,
  });
  await settle(element);
  return element;
}

async function poll(element: TkTestResult): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
  await settle(element);
}

describe("tk-test-result", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("shows the rules' result at once, then Claude's review and its plan changes", async () => {
    const reviews: Review[] = [];
    const element = await open(connection(reviews));

    expect(text(element)).toContain("The status changed from On course to Watch.");
    expect(text(find(element, "[data-value=nitrite]"))).toContain("Up from 0.7");
    expect(text(find(element, ".claude"))).toContain("Claude is reviewing this test…");
    expect(findAll(element, ".plan")).toEqual([]);

    reviews.push(REVIEW);
    await poll(element);

    expect(text(find(element, ".claude"))).toBe("Claude's review Not ready for fish yet.");
    expect(findAll(element, "[data-change]").map((row) => row.getAttribute("data-change"))).toEqual(
      ["p1", "p2"],
    );
    expect(text(find(element, "[data-change=p2]"))).toContain("Applied by the review. Because p2");
  });

  it("applies, rejects, keeps and undoes the plan changes", async () => {
    const conn = connection([REVIEW]);
    const element = await open(conn);
    let changed = 0;
    document.body.addEventListener("tk-changed", () => (changed += 1));

    find(element, "[data-change=p1] button.apply").click();
    await settle(element);
    expect(conn.sent).toContainEqual({ type: "tankkeeper/accept_proposal", proposal_id: "p1" });

    find(element, "[data-change=p1] button.reject").click();
    await settle(element);
    expect(conn.sent).toContainEqual({ type: "tankkeeper/reject_proposal", proposal_id: "p1" });

    find(element, "[data-change=p2] button.undo").click();
    await settle(element);
    expect(conn.last("undo_change").args).toEqual({ history_id: "h2" });
    expect(text(find(element, "[data-change=p2]"))).toContain("Undone");
    expect(changed).toBe(3);
  });

  it("keeps a change that applied itself without asking the server", async () => {
    const conn = connection([REVIEW]);
    const element = await open(conn);

    find(element, "[data-change=p2] button.keep").click();
    await settle(element);

    expect(text(find(element, "[data-change=p2]"))).toContain("Kept");
    expect(findAll(element, "[data-change=p2] button")).toEqual([]);
    expect(conn.types()).not.toContain("tankkeeper/undo_change");
  });

  it("says the plan stays as it is when the review changes nothing", async () => {
    const element = await open(connection([{ ...REVIEW, proposal_ids: [], applied_ids: [] }]));

    expect(text(find(element, ".plan"))).toBe(
      "Changes to your plan No changes to your plan: it stays as it is.",
    );
  });

  it("does not wait for a review that tests do not start", async () => {
    const conn = connection().on("get_claude", { review_on: ["task"] });
    const element = await open(conn);

    expect(text(find(element, ".claude"))).toContain("Tests do not start a review.");
    expect(conn.types()).not.toContain("tankkeeper/get_reviews");
  });

  it("says a tap or older test leaves the status as it is", async () => {
    const element = await open(connection([REVIEW]), { ...RECORDED, check_in: null });

    expect(text(find(element, "#status"))).toContain("This test does not change the tank's status");
  });

  it("keeps asking after a request fails, and shows the review once it comes", async () => {
    let calls = 0;
    const conn = connection().on("get_reviews", () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("Lost connection"), { code: "unknown" });
      return { reviews: [REVIEW] };
    });
    const element = await open(conn);
    await poll(element);

    expect(calls).toBeGreaterThan(1);

    expect(text(find(element, ".claude"))).toBe("Claude's review Not ready for fish yet.");
    expect(text(element)).not.toContain("Lost connection");
  });

  it("stops asking once it is closed", async () => {
    const conn = connection();
    const element = await open(conn);
    element.remove();
    const asked = conn.types().filter((type) => type === "tankkeeper/get_reviews").length;

    await poll(element);

    expect(conn.types().filter((type) => type === "tankkeeper/get_reviews").length).toBe(asked);
  });
});
