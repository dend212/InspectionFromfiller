import { describe, expect, it } from "vitest";
import { effectiveSince, formatPhoenixDateTime, formatPickerDate, phoenixDate } from "../dates";

describe("fieldcall dates", () => {
  it("phoenixDate at 2026-12-01T06:30:00Z is 2026-11-30 (Phoenix is UTC-7 all year)", () => {
    expect(phoenixDate(new Date("2026-12-01T06:30:00Z"))).toBe("2026-11-30");
    expect(phoenixDate(new Date("2026-12-01T07:00:00Z"))).toBe("2026-12-01");
  });

  it("effectiveSince clamps a since older than 364 days", () => {
    expect(effectiveSince("2026-12-08", new Date("2028-01-01T12:00:00Z"))).toBe("2027-01-02");
  });

  it("effectiveSince keeps a recent since", () => {
    expect(effectiveSince("2026-12-08", new Date("2026-12-20T12:00:00Z"))).toBe("2026-12-08");
  });

  it("formatPickerDate never shifts the day", () => {
    expect(formatPickerDate("2026-12-11")).toBe("Fri Dec 11");
    expect(formatPickerDate("2026-01-01")).toBe("Thu Jan 1");
    expect(formatPickerDate(null)).toBe("No date");
    expect(formatPickerDate("garbage")).toBe("No date");
  });

  it("formatPhoenixDateTime formats in Phoenix time", () => {
    expect(formatPhoenixDateTime("2026-12-11T17:42:00Z")).toBe("Dec 11, 10:42 AM");
    expect(formatPhoenixDateTime("nope")).toBe("");
    expect(formatPhoenixDateTime(null)).toBe("");
  });
});
