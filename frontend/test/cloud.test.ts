import { afterEach, describe, expect, it } from "vitest";
import { TankkeeperApi } from "../src/api";
import "../src/tk-cloud";
import type { TkCloud } from "../src/tk-cloud";
import type { CloudSettings } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const SETTINGS: CloudSettings = {
  credits: 12340,
  spent_today: 230,
  daily_cap: 1000,
  has_card: true,
  top_up: { on: false, below: 1000, pack: 10, declined_at: null },
  choices: {
    daily_cap: [500, 1000, 2000],
    top_up_below: [500, 1000],
    packs: [
      { dollars: 5, credits: 4440 },
      { dollars: 10, credits: 9180 },
    ],
  },
};

async function card(connection: FakeConnection): Promise<TkCloud> {
  const element = mount<TkCloud>("tk-cloud", { api: new TankkeeperApi(connection, "UTC") });
  await settle(element);
  return element;
}

function select(element: TkCloud, name: string): HTMLSelectElement {
  return find(element, `select[name='${name}']`) as HTMLSelectElement;
}

function topUp(element: TkCloud): HTMLInputElement {
  return find(element, "input[name='on']") as HTMLInputElement;
}

function options(element: TkCloud, name: string): string[] {
  return findAll(select(element, name), "option").map((option) => option.textContent.trim());
}

async function choose(element: TkCloud, name: string, value: string): Promise<void> {
  const field = select(element, name);
  field.value = value;
  field.dispatchEvent(new Event("change"));
  await settle(element);
}

async function save(element: TkCloud): Promise<void> {
  find(element, "button[type='submit']").click();
  await settle(element);
}

describe("tk-cloud", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("shows nothing while the tank is not linked", async () => {
    const element = await card(
      new FakeConnection().fail("cloud_settings", "not_linked", "Not linked"),
    );
    expect(text(element)).toBe("");
  });

  it("shows the credits, today's spend and the cloud's choices", async () => {
    const element = await card(new FakeConnection().on("cloud_settings", SETTINGS));
    expect(text(find(element, ".balance"))).toBe(
      "12,340 credits left 230 of 1,000 credits spent today",
    );
    expect(options(element, "daily_cap")).toEqual([
      "500 credits",
      "1,000 credits",
      "2,000 credits",
    ]);
    expect(select(element, "daily_cap").value).toBe("1000");
    expect(topUp(element).checked).toBe(false);
    expect(findAll(element, "select[name='below']")).toEqual([]);
    const buy = find(element, "a.buy") as HTMLAnchorElement;
    expect(buy.href).toBe("https://tank-keeper.com/account");
  });

  it("saves a new limit and auto top-up, and shows what the cloud saved", async () => {
    const saved = {
      ...SETTINGS,
      daily_cap: 2000,
      top_up: { on: true, below: 500, pack: 5, declined_at: null },
    };
    const connection = new FakeConnection()
      .on("cloud_settings", SETTINGS)
      .on("set_cloud_settings", saved);
    const element = await card(connection);

    await choose(element, "daily_cap", "2000");
    topUp(element).click();
    await settle(element);
    expect(options(element, "pack")).toEqual(["4,440 credits for $5", "9,180 credits for $10"]);
    await choose(element, "below", "500");
    await choose(element, "pack", "5");
    await save(element);

    const { type, ...sent } = connection.last("set_cloud_settings");
    expect(type).toBe("tankkeeper/set_cloud_settings");
    expect(sent).toEqual({ daily_cap: 2000, top_up: { on: true, below: 500, pack: 5 } });
    expect(text(find(element, ".balance"))).toContain("of 2,000 credits");
  });

  it("asks for a card before auto top-up can turn on, and warns near the limit", async () => {
    const element = await card(
      new FakeConnection().on("cloud_settings", { ...SETTINGS, has_card: false, spent_today: 980 }),
    );
    expect(topUp(element).disabled).toBe(true);
    expect(text(element)).toContain("Save a card at tank-keeper.com/account to turn this on.");
    expect(text(find(element, ".notice"))).toBe(
      "Almost at today's limit. Claude starts again at midnight UTC.",
    );
  });

  it("says when today's limit is reached", async () => {
    const element = await card(
      new FakeConnection().on("cloud_settings", { ...SETTINGS, spent_today: 1000 }),
    );
    expect(text(find(element, ".notice"))).toBe(
      "Today's limit is reached. Claude starts again at midnight UTC.",
    );
  });

  it("shows the cloud's reason when it turns a change down", async () => {
    const element = await card(
      new FakeConnection()
        .on("cloud_settings", SETTINGS)
        .fail("set_cloud_settings", "cloud", "Save a card on tank-keeper.com first."),
    );
    await save(element);
    expect(text(find(element, ".error"))).toBe("Save a card on tank-keeper.com first.");
  });

  it("shows why the settings could not be read", async () => {
    const element = await card(
      new FakeConnection().fail("cloud_settings", "cloud", "TankKeeper Cloud answered 500"),
    );
    expect(text(element)).toContain("TankKeeper Cloud answered 500");
  });
});
