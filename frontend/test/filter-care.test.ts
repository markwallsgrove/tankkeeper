import { afterEach, describe, expect, it } from "vitest";
import "../src/tk-filter-care";
import type { TkFilterCare } from "../src/tk-filter-care";
import type { CareItem, Values } from "../src/types";
import { find, findAll, mount, settle, text } from "./fake";
import { efx, efxWithSprayBar } from "./filter-fixture";

async function form(props: Partial<TkFilterCare> = {}): Promise<TkFilterCare> {
  const element = mount<TkFilterCare>("tk-filter-care", { filter: efx, ...props });
  await settle(element);
  return element;
}

function ticked(element: TkFilterCare): string[] {
  return findAll(element, "label.job")
    .filter((label) => (find(label, "input") as HTMLInputElement).checked)
    .map((label) => label.getAttribute("data-job") ?? "");
}

function saved(element: TkFilterCare): Values[] {
  const sent: Values[] = [];
  element.addEventListener("tk-save", (event) => {
    sent.push((event as CustomEvent<Values>).detail);
  });
  return sent;
}

describe("tk-filter-care", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("opens with the due jobs ticked, each job beside when it is due", async () => {
    const element = await form();
    expect(ticked(element)).toEqual(["clean:sponge"]);
    expect(text(find(element, "fieldset.filter-jobs"))).toBe(
      "The filter Serviced the filter In 8 days",
    );
    expect(text(find(element, "[data-job='clean:sponge']"))).toContain("Cleaned Black sponge");
    expect(find(element, "details.unscheduled").hasAttribute("open")).toBe(false);
  });

  it("lists the fittings between the filter and the media", async () => {
    const element = await form({ filter: efxWithSprayBar });
    expect(findAll(element, "fieldset legend").map(text)).toEqual([
      "The filter",
      "Fittings",
      "Media, in flow order",
    ]);
    expect(text(find(element, "fieldset.fitting-jobs"))).toBe(
      "Fittings Cleaned Spray bar Due today",
    );
    expect(ticked(element)).toEqual(["clean::spray_bar", "clean:sponge"]);
  });

  it("keeps the ticks when a reload hands in a new copy of the filter", async () => {
    const element = await form();
    const sponge = find(element, "[data-job='clean:sponge'] input") as HTMLInputElement;
    sponge.checked = false;
    sponge.dispatchEvent(new Event("change"));
    await settle(element);
    element.filter = { ...efx };
    await settle(element);
    expect(ticked(element)).toEqual([]);

    element.filter = { ...efx, id: "other" };
    await settle(element);
    expect(ticked(element)).toEqual(["clean:sponge"]);
  });

  it("drops the ticks of jobs a reload holds or takes away", async () => {
    const [sponge, service, carbon] = efx.care as [CareItem, CareItem, CareItem];
    const element = await form();
    element.ticked = new Set(["clean:sponge", "service:", "replace:carbon"]);
    await settle(element);
    element.filter = { ...efx, care: [sponge, { ...service, due: "held" }, carbon] };
    await settle(element);
    expect(ticked(element)).toEqual(["clean:sponge", "replace:carbon"]);
    expect(text(find(element, ".summary"))).toBe("2 jobs");
  });

  it("disables a held job and says why", async () => {
    const [sponge, service, carbon] = efx.care as [CareItem, CareItem, CareItem];
    const element = await form({
      filter: { ...efx, care: [sponge, service, { ...carbon, due: "held" }] },
    });
    const job = find(element, "[data-job='replace:carbon']");
    expect((find(job, "input") as HTMLInputElement).disabled).toBe(true);
    expect(text(job)).toContain("Leave alone while the tank cycles");
  });

  it("ticks a quick pick's jobs and shows it pressed", async () => {
    const element = await form();
    const [mechanical, full] = findAll(element, "button.preset") as HTMLElement[];
    expect(mechanical?.getAttribute("aria-pressed")).toBe("true");
    full?.click();
    await settle(element);
    expect(ticked(element)).toEqual(["service:", "clean:sponge", "replace:carbon"]);
    expect(full?.getAttribute("aria-pressed")).toBe("true");
    expect(mechanical?.getAttribute("aria-pressed")).toBe("false");
  });

  it("sends the ticked jobs, the flow and the notes, and names the task it completes", async () => {
    const element = await form({ tasks: ["Inspect the EFX 400"] });
    const sent = saved(element);
    const box = find(element, "[data-job='clean:carbon'] input") as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    find(element, "button.flow[data-flow=normal]").click();
    const notes = find(element, "textarea") as HTMLTextAreaElement;
    notes.value = "Washed in tank water";
    notes.dispatchEvent(new Event("input"));
    await settle(element);

    expect(find(element, "details.unscheduled").hasAttribute("open")).toBe(true);
    expect(text(find(element, ".summary"))).toBe(
      '2 jobs · flow normal · completes "Inspect the EFX 400"',
    );
    find(element, "button.save").click();
    expect(sent).toEqual([
      {
        filter_id: "efx",
        done: [
          { care: "clean", media_id: "sponge" },
          { care: "clean", media_id: "carbon" },
        ],
        flow: "normal",
        notes: "Washed in tank water",
      },
    ]);
  });

  it("can save the flow alone, and not with nothing picked", async () => {
    const element = await form();
    const sent = saved(element);
    const sponge = find(element, "[data-job='clean:sponge'] input") as HTMLInputElement;
    sponge.checked = false;
    sponge.dispatchEvent(new Event("change"));
    await settle(element);
    expect(text(find(element, ".summary"))).toBe("Tick what you did or pick the flow");
    expect((find(element, "button.save") as HTMLButtonElement).disabled).toBe(true);

    const weak = find(element, "button.flow[data-flow=weak]");
    weak.click();
    await settle(element);
    expect(weak.getAttribute("aria-pressed")).toBe("true");
    find(element, "button.save").click();
    expect(sent).toEqual([{ filter_id: "efx", done: [], flow: "weak" }]);

    weak.click();
    await settle(element);
    expect(weak.getAttribute("aria-pressed")).toBe("false");
    expect((find(element, "button.save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows an error, disables Save while busy and draws nothing without a filter", async () => {
    const element = await form({ busy: true, error: "Unknown medium" });
    expect(find(element, ".error").textContent).toBe("Unknown medium");
    expect((find(element, "button.save") as HTMLButtonElement).disabled).toBe(true);
    expect(text(await form({ filter: undefined }))).toBe("");
  });

  it("lists a filter with no scheduled jobs under jobs with no schedule only", async () => {
    const element = await form({ filter: { ...efx, service: null, care: [] } });
    expect(findAll(element, "fieldset.filter-jobs, fieldset.media-jobs")).toEqual([]);
    expect(findAll(element, "button.preset")).toEqual([]);
    expect(ticked(element)).toEqual([]);
  });
});
