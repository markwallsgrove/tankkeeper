import { describe, expect, it } from "vitest";
import { TankkeeperApi } from "../src/api";
import { CAMERA } from "../src/buttons";
import "../src/views/analyse";
import { ANALYSED, type TkAnalyse } from "../src/views/analyse";
import type { CameraInfo, ClaudeSettings, Light, PhotoCheck } from "../src/types";
import { FakeConnection, find, findAll, mount, settle, text } from "./fake";

const light = { id: "light1", state: "on" } as Light;
const claude = { ai_task: "ai_task.claude" } as ClaudeSettings;
const camera = { camera: "camera.tank" } as CameraInfo;
const check = { id: "c9", summary: "Brown film on the plant leaves." } as PhotoCheck;

function connection(lights: Light[] = [light]): FakeConnection {
  return new FakeConnection()
    .on("get_camera", camera)
    .on("get_claude", claude)
    .on("get_light", { today: "2026-11-26", lights, next_change: null });
}

async function toolbar(conn: FakeConnection, narrow = false): Promise<TkAnalyse> {
  const element = mount<TkAnalyse>("tk-analyse", { api: new TankkeeperApi(conn), narrow });
  await settle(element);
  return element;
}

function button(element: TkAnalyse): HTMLButtonElement {
  return find(element, "button.analyse") as HTMLButtonElement;
}

describe("tk-analyse", () => {
  it("is hidden while no camera is set", async () => {
    const element = await toolbar(connection().on("get_camera", { ...camera, camera: null }));
    expect(findAll(element, "button")).toEqual([]);
  });

  it("is a camera pill with its label, and no notes while a check can run", async () => {
    const element = await toolbar(connection());

    expect(button(element).getAttribute("aria-disabled")).toBe("false");
    expect(button(element).getAttribute("aria-label")).toBe("Analyse tank now");
    expect(text(button(element))).toBe("Analyse now");
    expect(button(element).querySelector("svg.icon path")?.getAttribute("d")).toBe(CAMERA);
    expect(findAll(element, ".dot, .pop")).toEqual([]);
    expect(button(element).hasAttribute("aria-describedby")).toBe(false);
  });

  it("reflects a phone, where the label hides", async () => {
    const element = await toolbar(connection(), true);
    expect(element.hasAttribute("narrow")).toBe(true);
  });

  it("is disabled with a note while every light is off", async () => {
    const off = [
      { ...light, state: "off" },
      { ...light, id: "light2", state: null },
    ] as Light[];
    const element = await toolbar(connection(off));

    expect(button(element).getAttribute("aria-disabled")).toBe("true");
    expect(findAll(element, ".dot")).toHaveLength(1);
    expect(button(element).getAttribute("aria-describedby")).toBe("notes");
    expect(find(element, "#notes").getAttribute("role")).toBe("tooltip");
    expect(text(find(element, "#notes .reason"))).toBe(
      "Every light is off, so the camera sees nothing.",
    );
  });

  it("loads again on a tap while dark, and shows why it is still blocked", async () => {
    const off = [{ ...light, state: "off" }] as Light[];
    const conn = connection(off);
    const element = await toolbar(conn);
    button(element).click();
    await settle(element);

    expect(conn.types().filter((type) => type === "tankkeeper/get_light")).toHaveLength(2);
    expect(conn.types()).not.toContain("tankkeeper/check_now");
    expect(element.hasAttribute("open")).toBe(true);
    element.dispatchEvent(new FocusEvent("focusout"));
    await settle(element);
    expect(element.open).toBe(false);
  });

  it("runs the check once a tap finds the lights on", async () => {
    let lights = [{ ...light, state: "off" }] as Light[];
    const conn = connection()
      .on("get_light", () => ({ today: "2026-11-26", lights, next_change: null }))
      .on("check_now", check);
    const element = await toolbar(conn);
    lights = [light];
    button(element).click();
    await settle(element);

    expect(button(element).getAttribute("aria-disabled")).toBe("false");
    expect(element.open).toBe(false);
    expect(conn.types()).not.toContain("tankkeeper/check_now");
    button(element).click();
    await settle(element);
    expect(conn.types()).toContain("tankkeeper/check_now");
  });

  it("can check with no lights, and with one light on", async () => {
    expect(button(await toolbar(connection([]))).getAttribute("aria-disabled")).toBe("false");
    const some = [{ ...light, state: "off" }, light] as Light[];
    expect(button(await toolbar(connection(some))).getAttribute("aria-disabled")).toBe("false");
  });

  it("notes that Claude does not look while no AI task entity is set", async () => {
    const element = await toolbar(connection().on("get_claude", { ...claude, ai_task: null }));

    expect(button(element).getAttribute("aria-disabled")).toBe("false");
    expect(text(find(element, "#notes .no-ai-task"))).toBe(
      "No AI task entity is set, so a check takes a photo but Claude does not look at it.",
    );
  });

  it("is disabled while a check runs, then hands the check on", async () => {
    let finish: (value: PhotoCheck) => void = () => undefined;
    const conn = connection().on(
      "check_now",
      () => new Promise<PhotoCheck>((resolve) => (finish = resolve)),
    );
    const element = await toolbar(conn);
    const analysed: unknown[] = [];
    document.body.addEventListener(ANALYSED, (event) => {
      analysed.push((event as CustomEvent).detail);
    });
    button(element).click();
    await settle(element);

    expect(button(element).getAttribute("aria-disabled")).toBe("true");
    expect(text(find(element, "#notes .reason"))).toBe("A check is running.");

    finish(check);
    await settle(element);

    expect(button(element).getAttribute("aria-disabled")).toBe("false");
    expect(findAll(element, ".pop")).toEqual([]);
    expect(analysed).toEqual([check]);
    expect(element.open).toBe(false);
  });

  it("notes why a check failed", async () => {
    const conn = connection().fail("check_now", "lights_off", "Every tank light is off");
    const element = await toolbar(conn);
    button(element).click();
    await settle(element);

    expect(text(find(element, "#notes .error"))).toBe("Every tank light is off");
    expect(findAll(element, ".dot")).toHaveLength(1);
    expect(element.open).toBe(true);
    element.dispatchEvent(new MouseEvent("mouseleave"));
    await settle(element);
    expect(element.hasAttribute("open")).toBe(false);
  });

  it("keeps the notes shut when the user leaves before a failed check returns", async () => {
    let fail: (error: Error) => void = () => undefined;
    const conn = connection().on(
      "check_now",
      () => new Promise<PhotoCheck>((_, reject) => (fail = reject)),
    );
    const element = await toolbar(conn);
    button(element).click();
    await settle(element);
    element.dispatchEvent(new FocusEvent("focusout"));
    fail(new Error("Every tank light is off"));
    await settle(element);

    expect(findAll(element, "#notes .error")).toHaveLength(1);
    expect(element.open).toBe(false);
  });

  it("shuts the notes on Escape", async () => {
    const element = await toolbar(connection().fail("check_now", "x", "Failed"));
    button(element).click();
    await settle(element);
    expect(element.open).toBe(true);
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle(element);
    expect(element.open).toBe(false);
  });
});
