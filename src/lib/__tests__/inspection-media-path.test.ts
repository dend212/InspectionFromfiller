import { describe, expect, it } from "vitest";
import {
  isInspectionStoragePath,
  isJobMediaPath,
  safeFileExtension,
  safeSectionLabel,
} from "@/lib/inspection-media-path";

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

describe("safeFileExtension", () => {
  it("keeps an ordinary extension, lower-cased", () => {
    expect(safeFileExtension("IMG_0001.JPG", "jpg")).toBe("jpg");
    expect(safeFileExtension("clip.final.MOV", "mp4")).toBe("mov");
    expect(safeFileExtension("a.heic", "jpg")).toBe("heic");
  });
  it.each([
    "x.jpg/../../reports/y",
    "x./reports/y",
    "photo.jp g",
    "photo.jpg\\..\\y",
    "photo.%2e%2e",
    "photo.a\u0000b",
    "photo.",
    "photo.abcdefghijk",
    "photo.\u00e9\u00e9",
    "..",
    "no-dot-at-all",
    "",
  ])("falls back for %j", (name) => {
    expect(safeFileExtension(name, "jpg")).toBe("jpg");
  });
  it("falls back for non-strings", () => {
    for (const v of [undefined, null, 5, {}, ["a.png"]])
      expect(safeFileExtension(v, "mp4")).toBe("mp4");
  });
});

describe("isJobMediaPath", () => {
  const JOB = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const ITEM = "33333333-3333-4333-8333-333333333333";
  const FILE = "44444444-4444-4444-8444-444444444444";

  it("accepts the two shapes the upload-url route hands out", () => {
    expect(isJobMediaPath(JOB, `jobs/${JOB}/general/${FILE}.jpg`, "general")).toBe(true);
    expect(isJobMediaPath(JOB, `jobs/${JOB}/general/${FILE}.mp4`, "general")).toBe(true);
    expect(
      isJobMediaPath(JOB, `jobs/${JOB}/items/${ITEM}/${FILE}.heic`, "checklist_item", ITEM),
    ).toBe(true);
    expect(
      isJobMediaPath(
        JOB,
        `jobs/${JOB}/items/${ITEM}/${FILE.toUpperCase()}.JPG`,
        "checklist_item",
        ITEM,
      ),
    ).toBe(true);
  });
  it.each([
    ["another job", `jobs/${OTHER}/general/${FILE}.jpg`, "general", undefined],
    ["the reports folder", `reports/${JOB}/report.pdf`, "general", undefined],
    ["an inspection folder", `${JOB}/photo/${FILE}.jpg`, "general", undefined],
    ["traversal", `jobs/${JOB}/general/../../reports/x.pdf`, "general", undefined],
    [
      "traversal into another job",
      `jobs/${JOB}/../${OTHER}/general/${FILE}.jpg`,
      "general",
      undefined,
    ],
    ["a dot segment", `jobs/${JOB}/./general/${FILE}.jpg`, "general", undefined],
    ["an empty segment", `jobs/${JOB}//general/${FILE}.jpg`, "general", undefined],
    ["a backslash", `jobs/${JOB}/general\\${FILE}.jpg`, "general", undefined],
    ["a percent escape", `jobs/${JOB}/general/%2e%2e/${FILE}.jpg`, "general", undefined],
    ["a control character", `jobs/${JOB}/general/${FILE}.jp\u0000g`, "general", undefined],
    ["a file name that is not a uuid", `jobs/${JOB}/general/passwd.jpg`, "general", undefined],
    ["a long extension", `jobs/${JOB}/general/${FILE}.abcdefghijklmnopq`, "general", undefined],
    ["no extension", `jobs/${JOB}/general/${FILE}`, "general", undefined],
    ["an extra segment", `jobs/${JOB}/general/x/${FILE}.jpg`, "general", undefined],
    [
      "the general folder for a checklist item upload",
      `jobs/${JOB}/general/${FILE}.jpg`,
      "checklist_item",
      ITEM,
    ],
    [
      "the items folder for a general upload",
      `jobs/${JOB}/items/${ITEM}/${FILE}.jpg`,
      "general",
      undefined,
    ],
    ["another checklist item", `jobs/${JOB}/items/${OTHER}/${FILE}.jpg`, "checklist_item", ITEM],
    [
      "a checklist item path without an item id",
      `jobs/${JOB}/items/${ITEM}/${FILE}.jpg`,
      "checklist_item",
      undefined,
    ],
    ["a job id prefix match", `jobs/${JOB}0/general/${FILE}.jpg`, "general", undefined],
    ["too long", `jobs/${JOB}/general/${FILE}.jpg${"a".repeat(300)}`, "general", undefined],
  ] as const)("rejects %s", (_n, path, bucket, item) => {
    expect(isJobMediaPath(JOB, path, bucket, item)).toBe(false);
  });
  it("rejects non-strings", () => {
    for (const v of [undefined, null, 5, {}, [`jobs/${JOB}/general/${FILE}.jpg`]]) {
      expect(isJobMediaPath(JOB, v, "general")).toBe(false);
    }
  });
});
