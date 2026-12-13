import fc from "fast-check";
import type { TankFilter } from "../src/types";
import { describe, expect, it } from "vitest";
import {
  SUGGESTIONS,
  careArgs,
  careJobs,
  careKey,
  careLabel,
  carePresets,
  daysLeft,
  dueChip,
  dueText,
  dueWhen,
  dueKeys,
  filterArgs,
  filterForTask,
  filterValues,
  fittingArg,
  fittingFrom,
  fittingValues,
  intervalFrom,
  intervalText,
  mediaFrom,
  mediaValues,
  nextJob,
  used,
} from "../src/filters";
import type { CareItem, FilterFitting, FilterMedia } from "../src/types";
import { efx, efxWithSprayBar } from "./filter-fixture";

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
    expect(filterArgs({ name: "Fluval", type: "sump", set_up: "" })).toEqual({
      name: "Fluval",
      type: "sump",
      inspect: SUGGESTIONS.filter?.inspect,
      service: SUGGESTIONS.filter?.service,
    });
  });

  it("gives a new canister a spray bar and a service note about the intake strainer", () => {
    const args = filterArgs({ name: "Fluval", type: "canister" });
    expect(args.fittings).toEqual([
      { name: "Spray bar", clean: SUGGESTIONS.fitting?.clean, cleaned: null },
    ]);
    expect((args.service as { note: string }).note).toContain("intake strainer");
    expect(filterArgs({ name: "Fluval", type: "canister", service_watch: 30 }).service).toEqual({
      watch_days: 30,
      act_days: 30,
      note: null,
    });
    expect(filterArgs({ type: "canister" }, efx)).toEqual({ type: "canister" });
  });

  it("sends only what changed", () => {
    expect(filterArgs({ flow_lph: null, service_act: 56 }, efx)).toEqual({
      flow_lph: null,
      service: { watch_days: 28, act_days: 56, note: null },
    });
    expect(filterValues(efx)).toMatchObject({ inspect_watch: null, service_watch: 28 });
  });
});

describe("filter care form", () => {
  const [sponge, service, carbon] = efx.care as [CareItem, CareItem, CareItem];
  const held = {
    ...efx,
    inspect: { watch_days: 7, act_days: 14, note: null },
    care: [
      { ...service, care: "inspect" as const, text: "Inspect EFX 400", due: "due" as const },
      sponge,
      service,
      { ...carbon, due: "held" as const },
    ],
  };

  it("lists the filter's jobs, then the media's in flow order, then jobs with no schedule", () => {
    const jobs = careJobs(efx);
    expect(jobs.filter.map((job) => [job.key, job.label, job.due])).toEqual([
      ["service:", "Serviced the filter", "ok"],
    ]);
    expect(jobs.media.map((job) => [job.key, job.label, job.due])).toEqual([
      ["clean:sponge", "Cleaned Black sponge", "late"],
      ["replace:carbon", "Replaced Carbon bag", "ok"],
    ]);
    expect(jobs.unscheduled.map((job) => [job.key, job.when])).toEqual([
      ["replace:sponge", ""],
      ["clean:carbon", ""],
    ]);
  });

  it("lists the fittings between the filter's jobs and the media's", () => {
    const jobs = careJobs(efxWithSprayBar);
    expect(jobs.fittings.map((job) => [job.key, job.label, job.due])).toEqual([
      ["clean::spray_bar", "Cleaned Spray bar", "due"],
    ]);
    const [fitting] = efxWithSprayBar.fittings as [FilterFitting];
    const unscheduled = careJobs({
      ...efxWithSprayBar,
      fittings: [{ ...fitting, clean: null }],
      care: efx.care,
    });
    expect(unscheduled.fittings).toEqual([]);
    expect(unscheduled.unscheduled[0]?.key).toBe("clean::spray_bar");
  });

  it("ticks a due fitting and leaves it out of the mechanical media pick", () => {
    const jobs = careJobs(efxWithSprayBar);
    expect(dueKeys(jobs)).toEqual(["clean::spray_bar", "clean:sponge"]);
    expect(carePresets(jobs)).toEqual([
      { label: "Clean mechanical media", keys: ["clean:sponge"] },
      {
        label: "Full service",
        keys: ["service:", "clean::spray_bar", "clean:sponge", "replace:carbon"],
      },
    ]);
    expect(careArgs(efxWithSprayBar, ["clean::spray_bar"], null, "").done).toEqual([
      { care: "clean", fitting_id: "spray_bar" },
    ]);
  });

  it("ticks the jobs that are due or late", () => {
    expect(dueKeys(careJobs(efx))).toEqual(["clean:sponge"]);
    expect(dueKeys(careJobs(held))).toEqual(["inspect:", "clean:sponge"]);
  });

  it("offers quick picks that leave out held jobs and picks that add nothing", () => {
    expect(carePresets(careJobs(efx))).toEqual([
      { label: "Clean mechanical media", keys: ["clean:sponge"] },
      { label: "Full service", keys: ["service:", "clean:sponge", "replace:carbon"] },
    ]);
    expect(carePresets(careJobs(held))).toEqual([
      { label: "Inspect only", keys: ["inspect:"] },
      { label: "Clean mechanical media", keys: ["inspect:", "clean:sponge"] },
      { label: "Full service", keys: ["inspect:", "service:", "clean:sponge"] },
    ]);
  });

  it("sends what was done, the flow and the notes", () => {
    expect(careArgs(efx, ["service:", "clean:sponge"], null, " ")).toEqual({
      filter_id: "efx",
      done: [{ care: "service" }, { care: "clean", media_id: "sponge" }],
    });
    expect(careArgs(efx, [], "weak", " Slow ")).toEqual({
      filter_id: "efx",
      done: [],
      flow: "weak",
      notes: "Slow",
    });
  });

  it("sends back each job it lists, with its care, medium or fitting", () => {
    const jobs = careJobs(efxWithSprayBar);
    const all = [...jobs.filter, ...jobs.fittings, ...jobs.media, ...jobs.unscheduled];
    fc.assert(
      fc.property(fc.subarray(all), (picked) => {
        const done = careArgs(
          efxWithSprayBar,
          picked.map((job) => job.key),
          null,
          "",
        ).done as {
          care: string;
          media_id?: string;
          fitting_id?: string;
        }[];
        expect(
          done.map((item) =>
            item.fitting_id === undefined
              ? `${item.care}:${item.media_id ?? ""}`
              : `${item.care}::${item.fitting_id}`,
          ),
        ).toEqual(picked.map((job) => job.key));
      }),
    );
  });
});

describe("the filter a task is about", () => {
  const fluval = { ...efx, id: "fx", name: "Fluval FX4" };

  it("finds the filter a task names by a word of its name", () => {
    expect(filterForTask("Inspect the EFX 400", [efx, fluval])?.id).toBe("efx");
    expect(filterForTask("Clean the fluval sponges", [efx, fluval])?.id).toBe("fx");
  });

  it("takes the only filter when a task says filter", () => {
    expect(filterForTask("Clean the filter", [efx])?.id).toBe("efx");
    expect(filterForTask("Clean the filter", [efx, fluval])).toBeUndefined();
    expect(filterForTask("Clean the filter", [{ ...efx, removed: "2026-11-30" }])).toBeUndefined();
  });

  it("ignores short or number-only words of a name and tasks that name no filter", () => {
    expect(filterForTask("Dose 400 ml", [efx])).toBeUndefined();
    expect(filterForTask("Trim plants", [efx])).toBeUndefined();
    expect(filterForTask("Check filters", [efx])).toBeUndefined();
  });

  it("does not take a task about something else for filter care", () => {
    const shrimp = { ...efx, id: "shrimp", name: "Shrimp sponge" };
    expect(filterForTask("Feed the shrimp", [shrimp])).toBeUndefined();
    expect(filterForTask("Feed the shrimp", [{ ...shrimp, name: "Shrimp" }])).toBeUndefined();
    expect(filterForTask("Rinse the shrimp", [{ ...shrimp, name: "Shrimp" }])?.id).toBe("shrimp");
    expect(filterForTask("Rinse the shrimp sponge", [shrimp])?.id).toBe("shrimp");
    expect(filterForTask("", [{ ...shrimp, name: "--" }])).toBeUndefined();
  });

  it("tells filters apart by the word only one of them has", () => {
    const sponge = { ...efx, id: "sponge", name: "Sponge filter" };
    const canister = { ...efx, id: "canister", name: "Canister filter" };
    expect(filterForTask("Clean the sponge filter", [sponge, canister])?.id).toBe("sponge");
    expect(filterForTask("Rinse the sponge", [sponge, canister])?.id).toBe("sponge");
    expect(filterForTask("Clean the filter", [sponge, canister])).toBeUndefined();
  });

  it("takes the longest name when one name holds another", () => {
    const short = { ...efx, id: "short", name: "EFX" };
    const long = { ...efx, id: "long", name: "EFX 400" };
    expect(filterForTask("Inspect the EFX 400", [short, long])?.id).toBe("long");
    expect(filterForTask("Inspect the EFX", [short, long])?.id).toBe("short");
  });

  it("finds a filter a care task names by a word of its name", () => {
    expect(filterForTask("Wash the EFX floss", [efx])?.id).toBe("efx");
    expect(filterForTask("EFX prefilter", [efx])?.id).toBe("efx");
    expect(filterForTask("Check the light", [{ ...efx, name: "Light" }])).toBeUndefined();
  });

  it("names a filter by its own word before a care word in another filter's name", () => {
    const sponge = { ...efx, id: "sponge", name: "Sponge filter" };
    expect(filterForTask("Rinse the EFX sponge", [sponge, efx])?.id).toBe("efx");
    expect(filterForTask("Rinse the sponge", [sponge, efx])?.id).toBe("sponge");
  });

  it("finds the filter a care task names among filters with their own names", () => {
    const word = fc
      .stringMatching(/^[a-z]{3,6}$/)
      .filter((text) => !["filter", "the"].includes(text));
    fc.assert(
      fc.property(
        fc.uniqueArray(word, { minLength: 1, maxLength: 4 }),
        fc.nat(),
        fc.boolean(),
        fc.constantFrom("Clean", "Rinse", "Inspect", "Service"),
        (names, pick, suffix, verb) => {
          const filters = names.map((name) => ({
            ...efx,
            id: name,
            name: suffix ? `${name} filter` : name,
          }));
          const target = filters[pick % filters.length] as TankFilter;
          expect(filterForTask(`${verb} the ${target.name}`, filters)?.id).toBe(target.id);
        },
      ),
    );
  });

  it("finds a filter by its name in any case, wherever it sits in the task", () => {
    fc.assert(
      fc.property(
        fc.string({ unit: fc.constantFrom("a", "b", " ", "1", ".") }),
        fc.string({ unit: fc.constantFrom("a", "b", " ", "1", ".") }),
        fc.boolean(),
        (before, after, upper) => {
          const name = upper ? efx.name.toUpperCase() : efx.name.toLowerCase();
          expect(filterForTask(`${before} ${name} ${after}`, [efx, fluval])?.id).toBe("efx");
        },
      ),
    );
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

describe("fittings", () => {
  const [fitting] = efxWithSprayBar.fittings as [FilterFitting];
  const [, , , item] = efxWithSprayBar.care as [CareItem, CareItem, CareItem, CareItem];

  it("round-trips a fitting through its form", () => {
    expect(fittingArg(fitting)).toEqual({
      id: "spray_bar",
      name: "Spray bar",
      clean: fitting.clean,
      cleaned: null,
    });
    expect(fittingValues(fitting)).toMatchObject({ clean_watch: 28, clean_act: 42 });
    expect(fittingFrom({}, fitting)).toEqual(fittingArg(fitting));
  });

  it("changes a fitting's days and date, and clears its schedule", () => {
    expect(fittingFrom({ clean_act: 56, cleaned: "2026-12-13" }, fitting)).toEqual({
      id: "spray_bar",
      name: "Spray bar",
      clean: { watch_days: 28, act_days: 56, note: null },
      cleaned: "2026-12-13",
    });
    expect(fittingFrom({ clean_watch: null, clean_act: null, cleaned: "" }, fitting)).toMatchObject(
      {
        clean: null,
        cleaned: null,
      },
    );
    expect(fittingFrom({ name: "Hose" }, { ...fitting, clean: null }).clean).toBeNull();
  });

  it("gives a new fitting the suggested clean", () => {
    expect(fittingFrom({ name: "Intake strainer" })).toEqual({
      name: "Intake strainer",
      clean: SUGGESTIONS.fitting?.clean,
      cleaned: null,
    });
  });

  it("keys and labels a fitting's care", () => {
    expect(careKey(item)).toBe("clean::spray_bar");
    expect(careKey(late)).toBe("clean:sponge");
    expect(careLabel(item)).toBe("Clean Spray bar");
  });
});
