import { describe, expect, it } from "vitest";
import {
  addDays,
  changeText,
  dayName,
  dayTitle,
  isoDate,
  relativeTime,
  shortTime,
  sourceText,
} from "../src/format";

describe("format", () => {
  it("adds days to an ISO date", () => {
    expect(addDays("2026-11-30", 2)).toBe("2026-12-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("says how long ago a time was", () => {
    const now = new Date("2026-11-26T12:00:00Z");
    const ago = (time: string): string => relativeTime(time, now);
    expect(ago("2026-11-26T12:00:30Z")).toBe("just now");
    expect(ago("2026-11-26T11:59:31Z")).toBe("just now");
    expect(ago("2026-11-26T11:59:00Z")).toBe("1 min ago");
    expect(ago("2026-11-26T11:01:00Z")).toBe("59 min ago");
    expect(ago("2026-11-26T11:00:00Z")).toBe("1 h ago");
    expect(ago("2026-11-25T12:00:01Z")).toBe("23 h ago");
    expect(ago("2026-11-25T12:00:00Z")).toBe("yesterday");
    expect(ago("2026-11-24T12:00:01Z")).toBe("yesterday");
    expect(ago("2026-11-24T12:00:00Z")).toBe("2 days ago");
    expect(ago("2026-11-19T12:00:01Z")).toBe("6 days ago");
    expect(ago("2026-11-19T12:00:00Z")).toBe(isoDate(new Date("2026-11-19T12:00:00Z")));
  });

  it("names a day in friendly words, relative to today", () => {
    expect(dayTitle("2026-11-29", "2026-11-29")).toBe("Today, Sun 29 Nov");
    expect(dayTitle("2026-11-30", "2026-11-29")).toBe("Tomorrow, Mon 30 Nov");
    expect(dayTitle("2026-11-28", "2026-11-29")).toBe("Yesterday, Sat 28 Nov");
    expect(dayTitle("2026-12-01", "2026-11-29")).toBe("Tue 1 Dec");
    expect(dayTitle("2027-01-04", "2026-11-29")).toBe("Mon 4 Jan 2027");
  });

  it("names a day and a time in short words, with the year only when it is not this year's", () => {
    expect(dayName("2026-11-28", "2026-11-29")).toBe("Sat 28 Nov");
    expect(dayName("2025-12-31", "2026-11-29")).toBe("Wed 31 Dec 2025");
  });

  it("gives today's local date", () => {
    expect(isoDate(new Date(2026, 10, 5, 23, 30))).toBe("2026-11-05");
  });

  it("gives the date in a time zone", () => {
    const noon = new Date("2026-11-26T12:00:00Z");
    expect(isoDate(noon, "Pacific/Kiritimati")).toBe("2026-11-27");
    expect(isoDate(noon, "Pacific/Pago_Pago")).toBe("2026-11-26");
  });

  it("shows a time without seconds", () => {
    expect(shortTime("2026-11-26T09:05:00+00:00")).toMatch(/^2026-11-26 \d\d:05$/);
  });

  it("describes where a change came from", () => {
    expect(sourceText("panel")).toBe("Panel");
    expect(sourceText("mcp")).toBe("Claude (MCP)");
    expect(sourceText("assist")).toBe("Assist");
    expect(sourceText("notification")).toBe("Notification");
    expect(sourceText("rule")).toBe("Rule");
    expect(sourceText("review")).toBe("Review");
    expect(sourceText("other")).toBe("other");
  });

  it("describes a change", () => {
    expect(
      changeText({ collection: "notes", record_id: "n1", before: null, after: { topic: "CO2" } }),
    ).toBe("Added to notes");
    expect(
      changeText({ collection: "notes", record_id: "n1", before: { topic: "CO2" }, after: null }),
    ).toBe("Removed from notes");
    expect(
      changeText({
        collection: "tank",
        record_id: "tank",
        before: { name: "Nano", notes: "" },
        after: { name: "Big", notes: "" },
      }),
    ).toBe("tank: name Nano → Big");
    expect(
      changeText({
        collection: "tank",
        record_id: "tank",
        before: { links: ["a"] },
        after: { links: [] },
      }),
    ).toBe('tank: links ["a"] → []');
  });
});
