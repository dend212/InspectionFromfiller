import { describe, expect, it } from "vitest";
import { applyPhotoResults } from "../photo-issues";

const IN = "adeq.tank.inlet_baffle";
const OUT = "adeq.tank.outlet_baffle";
const at = "2026-12-01T10:00:00.000Z";

describe("applyPhotoResults", () => {
  it("drops the issue of a photo that is now copied or already there", () => {
    const issues = [
      { kind: "photo" as const, key: IN, reason: "fetch_failed", at: "t" },
      { kind: "photo" as const, key: OUT, reason: "expired", at: "t" },
    ];
    expect(
      applyPhotoResults(
        issues,
        [
          { key: IN, status: "copied" },
          { key: OUT, status: "already" },
        ],
        at,
      ),
    ).toEqual([]);
  });
  it("a failed photo replaces its older issue and is listed once", () => {
    const issues = [{ kind: "photo" as const, key: IN, reason: "fetch_failed", at: "t" }];
    const out = applyPhotoResults(
      issues,
      [
        { key: IN, status: "failed", reason: "heic_unsupported" },
        { key: IN, status: "failed", reason: "heic_unsupported" },
      ],
      at,
    );
    expect(out).toEqual([{ kind: "photo", key: IN, reason: "heic_unsupported", at }]);
  });
  it("leaves other issues and photos not in the results alone, and does not mutate its input", () => {
    const issues = [
      { kind: "override" as const, reason: "x", at: "t" },
      { kind: "photo" as const, key: OUT, reason: "rejected", at: "t" },
    ];
    const copy = structuredClone(issues);
    expect(applyPhotoResults(issues, [{ key: IN, status: "copied" }], at)).toEqual(copy);
    expect(issues).toEqual(copy);
  });
  it("a copy result for a key keeps the warning that the same photo was used for both baffles", () => {
    const issues = [
      { kind: "photo" as const, key: OUT, reason: "same_photo_both_baffles", at: "t" },
    ];
    expect(applyPhotoResults(issues, [{ key: OUT, status: "copied" }], at)).toEqual(issues);
    expect(
      applyPhotoResults(issues, [{ key: OUT, status: "failed", reason: "expired" }], at),
    ).toEqual([...issues, { kind: "photo", key: OUT, reason: "expired", at }]);
  });
  it("a copy result for a key keeps a 'photo not taken' note", () => {
    const issues = [{ kind: "photo" as const, key: IN, reason: "not_taken", at: "t" }];
    expect(applyPhotoResults(issues, [{ key: IN, status: "copied" }], at)).toEqual(issues);
    expect(applyPhotoResults(issues, [{ key: IN, status: "already" }], at)).toEqual(issues);
  });
  it.each([
    "rejected",
    "missing",
    "bad_url",
    "expired",
    "fetch_failed",
    "too_large",
    "heic_unsupported",
    "unsupported_format",
    "undecodable",
    "store_failed",
  ])("an older %s issue for a photo that is now copied is dropped", (reason) => {
    const issues = [{ kind: "photo" as const, key: IN, reason, at: "t" }];
    expect(applyPhotoResults(issues, [{ key: IN, status: "copied" }], at)).toEqual([]);
  });
  it("only the copy outcomes go: a kept note and a stale failure on the same key are told apart", () => {
    const issues = [
      { kind: "photo" as const, key: OUT, reason: "same_photo_both_baffles", at: "t" },
      { kind: "photo" as const, key: OUT, reason: "fetch_failed", at: "t" },
      { kind: "photo" as const, key: IN, reason: "not_taken", at: "t" },
    ];
    expect(
      applyPhotoResults(
        issues,
        [
          { key: IN, status: "copied" },
          { key: OUT, status: "copied" },
        ],
        at,
      ),
    ).toEqual([issues[0], issues[2]]);
  });
  it("caps the list at 100", () => {
    const many = Array.from({ length: 100 }, (_, i) => ({
      kind: "override" as const,
      reason: `r${i}`,
      at: "t",
    }));
    expect(
      applyPhotoResults(many, [{ key: IN, status: "failed", reason: "bad_url" }], at),
    ).toHaveLength(100);
  });
});

describe("a marker settled by FieldCall's real answer", () => {
  it("'gone' replaces a still_copying marker for that key and nothing else", () => {
    const at = "2026-12-01T10:00:00.000Z";
    const out = applyPhotoResults(
      [
        { kind: "photo", key: "adeq.tank.inlet_baffle", reason: "still_copying", at },
        { kind: "photo", key: "adeq.tank.outlet_baffle", reason: "still_copying", at },
      ],
      [{ key: "adeq.tank.inlet_baffle", status: "failed", reason: "gone" }],
      at,
    );
    expect(out.map((i) => `${i.key}:${i.reason}`)).toEqual([
      "adeq.tank.outlet_baffle:still_copying",
      "adeq.tank.inlet_baffle:gone",
    ]);
  });
});
