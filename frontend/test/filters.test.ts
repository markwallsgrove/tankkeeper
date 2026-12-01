import { describe, expect, it } from "vitest";
import {
  SUGGESTIONS,
  careLabel,
  checkArgs,
  checkFields,
  daysLeft,
  dueChip,
  dueText,
  dueWhen,
  filterArgs,
  filterValues,
  intervalFrom,
  intervalText,
  mediaFrom,
  mediaValues,
  nextJob,
  used,
} from "../src/filters";
import type { CareItem, FilterMedia } from "../src/types";
import { efx } from "./filter-fixture";

const [sponge] = efx.media as [FilterMedia, FilterMedia];
const [late, service] = efx.care as [CareItem, CareItem, CareItem];

describe("intervals", () => {
  it("says how often, or never", () => {
    expect(intervalText(null)).toBe("never");
    expect(intervalText({ watch_days: 7, act_days: 7, note: null })).toBe("every 7 days");
    expect(intervalText({ watch_days: 7, act_days: 14, note: null })).toBe("every 7 to 14 days");
  });

  it("reads the two day fields, filling an empty one from the other", () => {
    const current = { watch_days: 14, act_days: 28, note: "Manual" };
    expect(intervalFrom({}, "clean", current)).toBeUndefined();
    expect(intervalFrom({ clean_watch: 10 }, "clean", current)).toEqual({
      watch_days: 10,
      act_days: 28,
      note: "Manual",
    });
    expect(intervalFrom({ clean_act: null }, "clean", null)).toBeNull();
    expect(intervalFrom({ clean_watch: 21, clean_act: null }, "clean", current)).toEqual({
      watch_days: 21,
      act_days: 21,
      note: "Manual",
    });
    expect(intervalFrom({ clean_act: 30 }, "clean", null)).toEqual({
      watch_days: 30,
      act_days: 30,
      note: null,
    });
  });
});

describe("media", () => {
  it("gives a new medium its kind's suggested days", () => {
    expect(mediaFrom({ name: "Ceramic", kind: "biological" })).toEqual({
      name: "Ceramic",
      kind: "biological",
      clean: SUGGESTIONS.biological?.clean,
      replace: null,
      cleaned: null,
      replaced: null,
    });
    expect(mediaFrom({ name: "Bag", kind: "unknown" }).clean).toBeNull();
    expect(mediaFrom({}).kind).toBe("other");
  });

  it("keeps a medium's id and what did not change", () => {
    expect(mediaFrom({ clean_watch: 21, cleaned: "2026-12-01" }, sponge)).toEqual({
      id: "sponge",
      name: "Black sponge",
      kind: "mechanical",
      clean: { watch_days: 21, act_days: 28, note: null },
      replace: null,
      cleaned: "2026-12-01",
      replaced: null,
    });
    expect(mediaFrom({ cleaned: "" }, { ...sponge, cleaned: "2026-12-01" }).cleaned).toBeNull();
  });

  it("puts each interval in two fields", () => {
    expect(mediaValues(sponge)).toMatchObject({
      clean_watch: 14,
      clean_act: 28,
      replace_watch: null,
      replace_act: null,
    });
  });
});

describe("filters", () => {
  it("gives a new filter the suggested inspect and service days", () => {
    expect(filterArgs({ name: "Fluval", type: "canister", set_up: "" })).toEqual({
      name: "Fluval",
      type: "canister",
      inspect: SUGGESTIONS.filter?.inspect,
      service: SUGGESTIONS.filter?.service,
    });
  });

  it("sends only what changed", () => {
    expect(filterArgs({ flow_lph: null, service_act: 56 }, efx)).toEqual({
      flow_lph: null,
      service: { watch_days: 28, act_days: 56, note: null },
    });
    expect(filterValues(efx)).toMatchObject({ inspect_watch: null, service_watch: 28 });
  });
});

describe("checks", () => {
  it("asks about each trigger the filter has, then the flow", () => {
    expect(checkFields(efx).map((field) => field.name)).toEqual([
      "service:",
      "clean:sponge",
      "replace:sponge",
      "clean:carbon",
      "replace:carbon",
      "flow",
      "notes",
    ]);
  });

  it("sends what was done, the flow and the notes", () => {
    expect(
      checkArgs(efx, { "service:": true, "clean:sponge": true, "replace:sponge": false, flow: "" }),
    ).toEqual({
      filter_id: "efx",
      done: [{ care: "service" }, { care: "clean", media_id: "sponge" }],
    });
    expect(checkArgs(efx, { flow: "weak", notes: "Slow" })).toEqual({
      filter_id: "efx",
      done: [],
      flow: "weak",
      notes: "Slow",
    });
  });
});

describe("when care is due", () => {
  it("finds the next job that is not held", () => {
    expect(nextJob(efx)).toBe(late);
    expect(nextJob({ ...efx, care: [{ ...late, due: "held" }, service] })).toBe(service);
    expect(nextJob({ ...efx, care: [] })).toBeUndefined();
  });

  it("counts days left and the share of the interval used", () => {
    expect(daysLeft(service)).toBe(8);
    expect(used(service)).toBeCloseTo(20 / 28);
    expect(used(late)).toBe(1);
  });

  it("says when it is due", () => {
    expect(dueText(service)).toBe("Due in 8 days");
    expect(dueText({ ...service, days: 27 })).toBe("Due tomorrow");
    expect(dueText({ ...service, days: 28, due: "due" })).toBe("Due today");
    expect(dueText({ ...service, days: 29, due: "due" })).toBe("1 day overdue");
    expect(dueText({ ...service, days: 30, due: "due" })).toBe("2 days overdue");
    expect(dueText(late)).toBe("15 days overdue");
    expect(dueText({ ...late, due: "held" })).toBe("On hold while cycling");
  });

  it("says when it is due with the day", () => {
    expect(dueWhen(service, "2026-12-20")).toBe("Due in 8 days · Mon 28 Dec");
    expect(dueWhen(late, "2026-12-20")).toBe("15 days overdue · since Sat 5 Dec");
    expect(dueWhen({ ...service, days: 28, due: "due" }, "2026-12-20")).toBe("Due today");
    expect(dueWhen({ ...service, due: "held" }, "2026-12-20")).toBe("On hold while cycling");
    expect(dueWhen(service, "2027-01-01")).toBe("Due in 8 days · Mon 28 Dec 2026");
  });

  it("says how far off it is in a few words", () => {
    expect(dueChip(service)).toBe("In 8 days");
    expect(dueChip({ ...service, days: 27 })).toBe("Tomorrow");
    expect(dueChip({ ...service, days: 28, due: "due" })).toBe("Due today");
    expect(dueChip({ ...service, days: 29, due: "due" })).toBe("1 day late");
    expect(dueChip(late)).toBe("15 days late");
    expect(dueChip({ ...late, due: "held" })).toBe("On hold");
  });

  it("names a job in the filter's card", () => {
    expect(careLabel(late)).toBe("Clean Black sponge");
    expect(careLabel(service)).toBe("Service the filter");
    expect(careLabel({ ...service, care: "inspect" })).toBe("Inspect the filter");
  });
});
