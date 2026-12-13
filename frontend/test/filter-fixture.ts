import type { CareItem, FilterInfo, TankFilter } from "../src/types";

function care(
  item: Partial<CareItem> & Pick<CareItem, "care" | "text" | "days" | "due">,
): CareItem {
  return {
    filter_id: "efx",
    media_id: null,
    fitting_id: null,
    name: "EFX 400",
    last: "2026-11-21",
    due_on: "2026-12-19",
    late_on: "2027-01-02",
    watch_days: 28,
    act_days: 42,
    note: null,
    ...item,
  };
}

export const efx: TankFilter = {
  id: "efx",
  name: "EFX 400",
  type: "canister",
  set_up: "2026-11-21",
  flow_lph: 1400,
  inspect: null,
  service: { watch_days: 28, act_days: 42, note: null },
  inspected: null,
  serviced: null,
  flow: "weaker",
  media: [
    {
      id: "sponge",
      name: "Black sponge",
      kind: "mechanical",
      clean: { watch_days: 14, act_days: 28, note: null },
      replace: null,
      cleaned: null,
      replaced: null,
    },
    {
      id: "carbon",
      name: "Carbon bag",
      kind: "chemical",
      clean: null,
      replace: { watch_days: 28, act_days: 42, note: "Replace every 4-6 weeks" },
      cleaned: null,
      replaced: null,
    },
  ],
  fittings: [],
  notes: "Under the cabinet",
  removed: null,
  care: [
    care({
      media_id: "sponge",
      name: "Black sponge",
      care: "clean",
      text: "Clean Black sponge",
      days: 29,
      watch_days: 14,
      act_days: 28,
      due_on: "2026-12-05",
      late_on: "2026-12-19",
      due: "late",
    }),
    care({ care: "service", text: "Service EFX 400", days: 20, due_on: "2026-12-28", due: "ok" }),
    care({
      media_id: "carbon",
      name: "Carbon bag",
      care: "replace",
      text: "Replace Carbon bag",
      days: 20,
      due_on: "2026-12-28",
      due: "ok",
    }),
  ],
};

/** The EFX with a spray bar that is due today. */
export const efxWithSprayBar: TankFilter = {
  ...efx,
  fittings: [
    {
      id: "spray_bar",
      name: "Spray bar",
      clean: { watch_days: 28, act_days: 42, note: null },
      cleaned: null,
    },
  ],
  care: [
    ...efx.care,
    care({
      fitting_id: "spray_bar",
      name: "Spray bar",
      care: "clean",
      text: "Clean Spray bar",
      days: 28,
      due_on: "2026-12-19",
      due: "due",
    }),
  ],
};

export const filterInfo: FilterInfo = { today: "2026-12-20", cycling: false, filters: [efx] };
