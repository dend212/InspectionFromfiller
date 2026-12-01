import { describe, expect, it } from "vitest";
import { formatCity, formatStreet, formatZip, mapFreeText, unitOf } from "@/lib/import-text";
import * as workiz from "@/lib/workiz/custom-fields";

const ok = (value: string) => ({ ok: true, value });
const skip = (reason: string) => ({ ok: false, reason });

describe("mapFreeText", () => {
  it("trims, collapses runs of spaces/tabs and keeps internal newlines", () => {
    expect(mapFreeText("  Baffle   cracked.\r\n\tRoots at outlet.  ")).toEqual(
      ok("Baffle cracked.\n Roots at outlet."),
    );
  });

  it("caps at 4,000 characters", () => {
    const result = mapFreeText("a".repeat(5000));
    expect(result.ok && result.value.length).toBe(4000);
  });

  it("drops empty text", () => {
    expect(mapFreeText("  ")).toEqual(skip("empty"));
  });

  it("drops none / n/a / no concerns answers only when asked (notable concerns)", () => {
    for (const raw of ["None", "none.", "N/A", "n/a", "NA", "No concern", "no concerns."]) {
      expect(mapFreeText(raw, { dropNoneAnswers: true })).toEqual(skip("empty"));
    }
    expect(mapFreeText("None", { dropNoneAnswers: false })).toEqual(ok("None"));
    expect(mapFreeText("None of the risers are sealed", { dropNoneAnswers: true })).toEqual(
      ok("None of the risers are sealed"),
    );
  });
});

describe("address formatters (§5.1)", () => {
  it("formatStreet trims, collapses whitespace and appends #unit", () => {
    expect(formatStreet("  100  E Example   Rd ", "")).toBe("100 E Example Rd");
    expect(formatStreet("100 E Example Rd", " 12 ")).toBe("100 E Example Rd #12");
    expect(formatStreet("100 E Example Rd", "#12")).toBe("100 E Example Rd #12");
    expect(formatStreet("", "")).toBe("");
  });

  it("formatCity title-cases only all-lower or all-upper values", () => {
    expect(formatCity("laveen")).toBe("Laveen");
    expect(formatCity("CAVE CREEK")).toBe("Cave Creek");
    expect(formatCity(" McDowell  Mountain ")).toBe("McDowell Mountain");
    expect(formatCity("")).toBe("");
  });

  it("formatZip keeps 5-digit and ZIP+4 (first five), rejects the rest", () => {
    expect(formatZip("85331")).toBe("85331");
    expect(formatZip(" 85331-1234 ")).toBe("85331");
    expect(formatZip("8533")).toBeNull();
    expect(formatZip("AZ 85331")).toBeNull();
    expect(formatZip("")).toBeNull();
  });
});

describe("unitOf", () => {
  it("strips the unit word and keeps the bare unit", () => {
    expect(unitOf("#5")).toBe("5");
    expect(unitOf("Unit 5")).toBe("5");
    expect(unitOf("apt. 12B")).toBe("12B");
    expect(unitOf("Suite 100")).toBe("100");
    expect(unitOf("  ")).toBe("");
    expect(unitOf(null)).toBe("");
    expect(unitOf(undefined)).toBe("");
  });
});

describe("Workiz re-exports", () => {
  it("are the very same functions", () => {
    expect(workiz.formatWorkizStreet).toBe(formatStreet);
    expect(workiz.formatWorkizCity).toBe(formatCity);
    expect(workiz.formatWorkizZip).toBe(formatZip);
    expect(workiz.mapFreeText).toBe(mapFreeText);
  });
});
