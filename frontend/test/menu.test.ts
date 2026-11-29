import { describe, expect, it } from "vitest";
import { DELETE, MORE, PENCIL } from "../src/buttons";
import "../src/tk-menu";
import type { MenuItem, TkMenu } from "../src/tk-menu";
import { find, findAll, mount, settle } from "./fake";

function menu(clicks: string[], disabled = false): TkMenu {
  const items: MenuItem[] = [
    { icon: PENCIL, label: "Edit", className: "edit", onClick: () => clicks.push("edit") },
    {
      icon: DELETE,
      label: "Remove",
      className: "remove",
      confirm: "Remove this task?",
      onClick: () => clicks.push("remove"),
    },
  ];
  return mount<TkMenu>("tk-menu", { items, disabled });
}

describe("tk-menu", () => {
  it("opens from a named ⋮ button and closes after an item runs", async () => {
    const clicks: string[] = [];
    const element = menu(clicks);
    await settle(element);
    const more = find(element, "ha-icon-button.more") as HTMLElement & { path: string };
    expect([more.getAttribute("label"), more.path]).toEqual(["More", MORE]);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(findAll(element, "[role=menu]")).toHaveLength(0);

    more.click();
    await settle(element);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(findAll(element, "[role=menuitem]").map((item) => item.textContent.trim())).toEqual([
      "Edit",
      "Remove",
    ]);

    find(element, "button.edit").click();
    await settle(element);
    expect(clicks).toEqual(["edit"]);
    expect(findAll(element, "[role=menu]")).toHaveLength(0);
  });

  it("asks to confirm before an item that needs it, and Cancel runs nothing", async () => {
    const clicks: string[] = [];
    const element = menu(clicks);
    await settle(element);
    find(element, "ha-icon-button.more").click();
    await settle(element);

    find(element, "button.remove").click();
    await settle(element);
    expect(clicks).toEqual([]);
    expect(find(element, "[role=alertdialog]").textContent).toContain("Remove this task?");
    find(element, "button.cancel").click();
    await settle(element);
    expect(clicks).toEqual([]);
    expect(findAll(element, "[role=alertdialog]")).toHaveLength(0);

    find(element, "ha-icon-button.more").click();
    await settle(element);
    find(element, "button.remove").click();
    await settle(element);
    find(element, "button.confirm").click();
    await settle(element);
    expect(clicks).toEqual(["remove"]);
    expect(findAll(element, "[role=menu], [role=alertdialog]")).toHaveLength(0);
  });

  it("closes on Escape, on a click outside and on the ⋮ button", async () => {
    const element = menu([]);
    await settle(element);
    const open = async (): Promise<void> => {
      find(element, "ha-icon-button.more").click();
      await settle(element);
      expect(findAll(element, "[role=menu]")).toHaveLength(1);
    };

    await open();
    find(element, "[role=menu]").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    );
    await settle(element);
    expect(findAll(element, "[role=menu]")).toHaveLength(0);

    await open();
    find(element, "[role=menu]").dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true }),
    );
    await settle(element);
    expect(findAll(element, "[role=menu]")).toHaveLength(1);
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    await settle(element);
    expect(findAll(element, "[role=menu]")).toHaveLength(0);

    await open();
    find(element, "ha-icon-button.more").click();
    await settle(element);
    expect(findAll(element, "[role=menu]")).toHaveLength(0);
    element.remove();
  });

  it("moves focus into the menu when it opens, so Escape reaches it", async () => {
    const element = menu([]);
    await settle(element);
    find(element, "ha-icon-button.more").click();
    await settle(element);

    expect(element.shadowRoot?.activeElement).toBe(find(element, "button.edit"));
    element.remove();
  });

  it("is closed when it comes back on the page", async () => {
    const element = menu([]);
    await settle(element);
    find(element, "ha-icon-button.more").click();
    await settle(element);

    element.remove();
    document.body.append(element);
    await settle(element);
    expect(findAll(element, "[role=menu]")).toHaveLength(0);
    element.remove();
  });

  it("closes when it is disabled while open", async () => {
    const clicks: string[] = [];
    const element = menu(clicks);
    await settle(element);
    find(element, "ha-icon-button.more").click();
    await settle(element);

    element.disabled = true;
    await settle(element);
    expect(findAll(element, "[role=menu]")).toHaveLength(0);
    expect(clicks).toEqual([]);
    element.remove();
  });

  it("does not open while disabled", async () => {
    const element = menu([], true);
    await settle(element);
    find(element, "ha-icon-button.more").click();
    await settle(element);
    expect(findAll(element, "[role=menu]")).toHaveLength(0);
  });
});
