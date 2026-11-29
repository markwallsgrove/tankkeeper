import { describe, expect, it } from "vitest";
import { shared } from "../src/base";
import { tokens } from "../src/tokens";

/** Every font shorthand in the styles, as written. */
function fonts(cssText: string): string[] {
  return [...cssText.matchAll(/(?:--tk-type-[a-z]+|font)\s*:\s*([^;]+);/g)].map(
    (match) => match[1] ?? "",
  );
}

describe("tokens", () => {
  it("never uses inherit as a family in a font shorthand, which makes the browser drop it", () => {
    const all = fonts(tokens.cssText + shared.cssText);

    expect(all.length).toBeGreaterThan(6);
    expect(all.filter((value) => /\binherit\b/.test(value) && /\d+px/.test(value))).toEqual([]);
  });
});
