import { describe, expect, it } from "vitest";
import { TankkeeperApi } from "../src/api";
import { CHANGED } from "../src/base";
import "../src/views/feeding";
import { mealWhen, type TkFeeding } from "../src/views/feeding";
import type { FeedingInfo, Meal } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const flakes: Meal = { anchor: "light_on", offset_minutes: 30, food: "Flakes", amount: "A pinch" };
const pellets: Meal = { anchor: "light_off", offset_minutes: -30, food: "Pellets", amount: "" };

const on: FeedingInfo = {
  enabled: true,
  meals: [flakes, pellets],
  fast_days: ["sun"],
  rise_watch: 2,
  food_left_watch: 2,
  today: "2026-12-03",
  meals_today: [
    { meal: 0, time: "12:30", food: "Flakes", amount: "A pinch", outcome: "eaten" },
    { meal: 1, time: "19:30", food: "Pellets", amount: "", outcome: null },
  ],
  signs: {
    too_much: false,
    nitrate_per_day: null,
    nitrate_since: null,
    food_left: 0,
    reasons: [],
    action: null,
  },
};

const tooMuch: FeedingInfo = {
  ...on,
  signs: {
    too_much: true,
    nitrate_per_day: 3,
    nitrate_since: "2026-11-27",
    food_left: 2,
    reasons: ["Nitrate rose 3 ppm a day from 40 to 52 since 27 Nov, above 2."],
    action: "Feed less: cut each meal by about a quarter.",
  },
};

async function setup(
  info: FeedingInfo,
  conn = new FakeConnection(),
): Promise<{ element: TkFeeding; conn: FakeConnection }> {
  conn.on("get_feeding", info).on("set_feeding", { applied: true }).on("record_feed", {});
  const element = mount<TkFeeding>("tk-feeding", { api: new TankkeeperApi(conn) });
  await settle(element);
  return { element, conn };
}

function save(element: Element, selector: string, detail: Record<string, unknown>): void {
  find(element, selector).dispatchEvent(
    new CustomEvent("tk-save", { detail, bubbles: true, composed: true }),
  );
}

async function openSettings(element: TkFeeding): Promise<void> {
  find(element, "button.toggle").click();
  await settle(element);
}

describe("tk-feeding", () => {
  it("says when it is off and turns on from the panel", async () => {
    const { element, conn } = await setup({ ...on, enabled: false, meals_today: [] });

    expect(text(element)).toContain("No fish in the tank. No reminders are sent.");
    let changed = 0;
    element.addEventListener(CHANGED, () => (changed += 1));
    find(element, "button.on").click();
    await settle(element);

    expect(conn.last("set_feeding").args).toEqual({ enabled: true });
    expect(changed).toBe(1);
  });

  it("shows today's meals with what happened, and records a meal", async () => {
    const { element, conn } = await setup(on);

    expect(text(find(element, "[data-meal='0']"))).toBe("12:30 Flakes, A pinch Fed");
    expect(findAll(element, "[data-meal='0'] button")).toEqual([]);
    find(element, "[data-meal='1'] button.food_left").click();
    await settle(element);

    expect(conn.last("record_feed").args).toEqual({ meal: 1, outcome: "food_left" });
  });

  it.each([
    ["eaten", "Fed"],
    ["skipped", "Skip"],
  ])("records %s from its button", async (outcome, label) => {
    const { element, conn } = await setup(on);
    const button = findAll(element, "[data-meal='1'] button").find((found) =>
      found.textContent.includes(label),
    ) as HTMLElement;
    button.click();
    await settle(element);

    expect(conn.last("record_feed").args).toEqual({ meal: 1, outcome });
  });

  it("says when no meal is due today", async () => {
    const { element } = await setup({ ...on, meals_today: [] });

    expect(text(element)).toContain("No meals today");
  });

  it("says to feed less with the reasons", async () => {
    const { element } = await setup(tooMuch);

    expect(find(element, ".chip.watch").textContent).toBe("Feed less");
    expect(text(find(element, ".signs"))).toBe(
      "Nitrate rose 3 ppm a day from 40 to 52 since 27 Nov, above 2. Feed less: cut each meal by about a quarter.",
    );
  });

  it("shows the reasons without an action", async () => {
    const { element } = await setup({ ...tooMuch, signs: { ...tooMuch.signs, action: null } });

    expect(findAll(element, ".signs p")).toHaveLength(1);
  });

  it("opens and closes the meals and limits", async () => {
    const { element } = await setup(on);
    await openSettings(element);

    expect(findAll(element, ".meals li").map((row) => text(row))).toEqual([
      "Flakes, A pinch · 30 min after light on",
      "Pellets · 30 min before light off",
    ]);
    await openSettings(element);
    expect(findAll(element, ".settings")).toEqual([]);
  });

  it("changes, adds and removes meals as a whole list", async () => {
    const { element, conn } = await setup(on);
    await openSettings(element);

    find(element, "[data-edit='1'] ha-icon-button.edit").click();
    await settle(element);
    save(element, "tk-form.meal", { food: "Wafer" });
    await settle(element);
    expect(conn.last("set_feeding").args).toEqual({
      meals: [flakes, { ...pellets, food: "Wafer" }],
    });

    find(element, "button.add").click();
    await settle(element);
    save(element, "tk-form.meal", { food: "Bloodworm", offset_minutes: 60 });
    await settle(element);
    expect(conn.last("set_feeding").args).toEqual({
      meals: [
        ...on.meals,
        { anchor: "light_on", offset_minutes: 60, food: "Bloodworm", amount: "" },
      ],
    });

    find(element, "[data-edit='0'] ha-icon-button.remove").click();
    await settle(element);
    expect(conn.last("set_feeding").args).toEqual({ meals: [pellets] });
  });

  it("keeps the last meal and stops at six", async () => {
    const one = { ...on, meals: [flakes] };
    const { element } = await setup(one);
    await openSettings(element);

    expect(find(element, "ha-icon-button.remove").hasAttribute("disabled")).toBe(true);

    const six = await setup({ ...on, meals: Array.from({ length: 6 }, () => flakes) });
    await openSettings(six.element);
    expect((find(six.element, "button.add") as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves the fast days and limits, and skips an unchanged form", async () => {
    const { element, conn } = await setup(on);
    await openSettings(element);

    find(element, "button.limits").click();
    await settle(element);
    save(element, "tk-form.limits", {});
    await settle(element);
    expect(conn.types()).not.toContain("tankkeeper/set_feeding");

    find(element, "button.limits").click();
    await settle(element);
    save(element, "tk-form.limits", { fast_days: ["sat", "sun"], rise_watch: 3 });
    await settle(element);
    expect(conn.last("set_feeding").args).toEqual({ fast_days: ["sat", "sun"], rise_watch: 3 });
  });

  it("turns off", async () => {
    const { element, conn } = await setup(on);
    await openSettings(element);

    find(element, "button.off").click();
    await settle(element);

    expect(conn.last("set_feeding").args).toEqual({ enabled: false });
  });

  it("shows a refused meal and tells no one", async () => {
    const conn = new FakeConnection();
    const { element } = await setup(on, conn);
    conn.fail("record_feed", "not_found", "No meal 1 is due on 2026-12-03");
    let changed = 0;
    element.addEventListener(CHANGED, () => (changed += 1));
    find(element, "[data-meal='1'] button.skipped").click();
    await settle(element);

    expect(text(element)).toContain("No meal 1 is due on 2026-12-03");
    expect(changed).toBe(0);
  });

  it("shows a failed load", async () => {
    const conn = new FakeConnection().fail("get_feeding", "unknown_error", "Down");
    const element = mount<TkFeeding>("tk-feeding", { api: new TankkeeperApi(conn) });
    await settle(element);

    expect(text(element)).toBe("Down");
  });

  it("says when a meal is at the light", () => {
    expect(mealWhen({ anchor: "light_off", offset_minutes: 0, food: "Flakes", amount: "" })).toBe(
      "At light off",
    );
  });
});
