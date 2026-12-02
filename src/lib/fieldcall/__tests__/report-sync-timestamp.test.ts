import { describe, expect, it } from "vitest";
import { parseDbTimestamp } from "../report-sync";

describe("parseDbTimestamp", () => {
  it("reads a timestamp without time zone as UTC", () => {
    expect(parseDbTimestamp("2026-12-01 04:15:06.46")?.toISOString()).toBe(
      "2026-12-01T04:15:06.460Z",
    );
  });

  it("keeps the offset of a timestamp with time zone (production sent_at)", () => {
    expect(parseDbTimestamp("2026-11-20 17:44:55.804+00")?.toISOString()).toBe(
      "2026-11-20T17:44:55.804Z",
    );
    expect(parseDbTimestamp("2026-11-20 10:44:55.804-07")?.toISOString()).toBe(
      "2026-11-20T17:44:55.804Z",
    );
    expect(parseDbTimestamp("2026-11-20 23:14:55+05:30")?.toISOString()).toBe(
      "2026-11-20T17:44:55.000Z",
    );
    expect(parseDbTimestamp("2026-11-20T17:44:55.804Z")?.toISOString()).toBe(
      "2026-11-20T17:44:55.804Z",
    );
  });

  it("passes dates and null through", () => {
    const date = new Date("2026-12-01T00:00:00Z");
    expect(parseDbTimestamp(date)).toBe(date);
    expect(parseDbTimestamp(null)).toBeNull();
  });
});
