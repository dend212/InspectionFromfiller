import { describe, expect, it } from "vitest";
import { isInspectionStoragePath, safeSectionLabel } from "@/lib/inspection-media-path";

describe("isInspectionStoragePath", () => {
  it.each([
    "insp/septic-tank/u.jpg",
    "insp/Form Scan/u.jpg",
    "insp/video/u.mp4",
  ])("accepts %s", (p) => {
    expect(isInspectionStoragePath("insp", p)).toBe(true);
  });

  it.each([
    "reports/insp/report.pdf",
    "other/x.jpg",
    "insp/../reports/x.pdf",
    "insp/./x",
    "insp//x",
    "insp\\x",
    "insp/%2e%2e/x",
    `insp/${"a".repeat(300)}`,
    "insp",
    "insp/",
    "insp/a\u0000b",
    "insp/a\nb",
  ])("rejects %j", (p) => {
    expect(isInspectionStoragePath("insp", p)).toBe(false);
  });

  it("rejects non-strings", () => {
    for (const v of [undefined, null, 5, {}, ["insp/x"]]) {
      expect(isInspectionStoragePath("insp", v)).toBe(false);
    }
  });

  it("does not accept another inspection's folder or a prefix match", () => {
    expect(isInspectionStoragePath("insp-1", "insp-12/x.jpg")).toBe(false);
    expect(isInspectionStoragePath("insp-1", "insp-2/x.jpg")).toBe(false);
  });
});

describe("safeSectionLabel", () => {
  it("falls back for traversal and odd characters", () => {
    expect(safeSectionLabel("../reports", "photo")).toBe("photo");
    expect(safeSectionLabel("a/b", "photo")).toBe("photo");
    expect(safeSectionLabel("x".repeat(41), "photo")).toBe("photo");
    expect(safeSectionLabel("", "video")).toBe("video");
    expect(safeSectionLabel(42, "video")).toBe("video");
  });

  it("keeps normal labels (trimmed)", () => {
    expect(safeSectionLabel("Form Scan", "photo")).toBe("Form Scan");
    expect(safeSectionLabel("septic-tank", "photo")).toBe("septic-tank");
    expect(safeSectionLabel("  facility_info ", "photo")).toBe("facility_info");
    expect(safeSectionLabel(undefined, "video")).toBe("video");
  });
});
