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
