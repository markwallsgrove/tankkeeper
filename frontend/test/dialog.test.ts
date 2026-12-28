import { afterEach, describe, expect, it } from "vitest";
import type { CSSResult } from "lit";
import { PHONE_WIDTH, TkDialog } from "../src/tk-dialog";
import { find, mount, settle, text } from "./fake";

describe("tk-dialog", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("opens with its heading and what is slotted in", async () => {
    const element = mount<TkDialog>("tk-dialog", { heading: "Record a dose" });
    element.append(document.createTextNode("The form"));
    await settle(element);

    const dialog = find(element, "dialog") as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(find(element, "#heading").textContent).toBe("Record a dose");
    expect(dialog.getAttribute("aria-labelledby")).toBe("heading");
    expect(text(element)).toContain("Record a dose");
    expect(element.textContent).toBe("The form");
  });

  it("closes from its close button and says so", async () => {
    const element = mount<TkDialog>("tk-dialog", { heading: "Add a task" });
    await settle(element);
    let closed = 0;
    document.body.addEventListener("tk-dialog-closed", () => (closed += 1));

    find(element, "ha-icon-button.close").click();

    expect((find(element, "dialog") as HTMLDialogElement).open).toBe(false);
    expect(closed).toBe(1);
  });

  it("is narrow unless asked to be wide", async () => {
    const element = mount<TkDialog>("tk-dialog", { heading: "A photo" });
    await settle(element);
    expect(element.hasAttribute("wide")).toBe(false);

    element.wide = true;
    await settle(element);

    expect(element.hasAttribute("wide")).toBe(true);
  });

  it("fills the phone screen only when asked to be full", async () => {
    const element = mount<TkDialog>("tk-dialog", { heading: "Did they eat it all?" });
    await settle(element);
    expect(element.hasAttribute("full")).toBe(false);

    element.full = true;
    await settle(element);

    expect(element.hasAttribute("full")).toBe(true);
    const css = TkDialog.elementStyles.map((style) => (style as CSSResult).cssText).join("");
    expect(css).toContain(`@media (max-width: ${String(PHONE_WIDTH)}px)`);
    expect(css).toContain(":host([full]) dialog[open]");
  });
});
