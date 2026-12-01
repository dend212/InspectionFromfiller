import { describe, expect, expectTypeOf, it } from "vitest";
import {
  EDITED_DOT_CLASS,
  isOnsiteEntry,
  ONSITE_RECORD_PREFIX,
  onsiteRecordId,
  SOURCE_META,
  VERIFIED_DOT_CLASS,
} from "@/lib/prefill/sources";
import {
  emptyStages,
  MAX_PREFILL_RUNS_PER_HOUR,
  PREFILL_FILL_THRESHOLD,
  type PrefillSource,
  type PrefillTrigger,
} from "@/lib/prefill/types";

describe("SOURCE_META", () => {
  it("has a label, dot colour and accent for every source", () => {
    for (const source of [
      "assessor",
      "permit",
      "listing",
      "scan",
      "workiz",
      "fieldcall",
    ] as const) {
      expect(SOURCE_META[source].label).toBeTruthy();
      expect(SOURCE_META[source].dotClass).toMatch(/^bg-/);
      expect(SOURCE_META[source].accentClass).toContain("border-");
    }
  });

  it("uses the spec colours", () => {
    expect(SOURCE_META.assessor.dotClass).toBe("bg-blue-500");
    expect(SOURCE_META.permit.dotClass).toBe("bg-amber-500");
    expect(SOURCE_META.listing.dotClass).toBe("bg-violet-500");
    expect(SOURCE_META.scan.dotClass).toBe("bg-green-600");
    expect(EDITED_DOT_CLASS).toBe("bg-gray-400");
    expect(VERIFIED_DOT_CLASS).toBe("bg-emerald-600");
  });

  it("has a pink Workiz source (distinct from blue/amber/violet/green and from destructive red)", () => {
    expect(SOURCE_META.workiz).toEqual({
      label: "Workiz (legacy)",
      dotClass: "bg-pink-500",
      accentClass: "border-pink-300 text-pink-900 bg-pink-50",
    });
  });

  it("has a teal FieldCall source", () => {
    expect(SOURCE_META.fieldcall).toEqual({
      label: "FieldCall",
      dotClass: "bg-teal-600",
      accentClass: "border-teal-300 text-teal-900 bg-teal-50",
    });
  });

  it("types include fieldcall", () => {
    expectTypeOf<"fieldcall">().toMatchTypeOf<PrefillSource>();
    expectTypeOf<"fieldcall_import">().toMatchTypeOf<PrefillTrigger>();
  });
});

describe("types helpers", () => {
  it("emptyStages returns three independent pending stages with empty links", () => {
    const stages = emptyStages();
    expect(Object.keys(stages).sort()).toEqual(["assessor", "listing", "permits"]);
    for (const stage of Object.values(stages)) {
      expect(stage).toEqual({ status: "pending", links: [] });
    }
    expect(stages.assessor).not.toBe(stages.listing);
    expect(stages.assessor.links).not.toBe(stages.listing.links);
  });

  it("exposes the spec thresholds", () => {
    expect(PREFILL_FILL_THRESHOLD).toBe(0.75);
    expect(MAX_PREFILL_RUNS_PER_HOUR).toBe(3);
  });
});

describe("isOnsiteEntry", () => {
  const ITEM = "89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
  const base = { source: "fieldcall", kind: "fill", recordId: onsiteRecordId(ITEM) } as const;

  it("builds the record id from the prefix and the item id", () => {
    expect(ONSITE_RECORD_PREFIX).toBe("fcp-item:");
    expect(onsiteRecordId(ITEM)).toBe(`fcp-item:${ITEM}`);
  });
  it("is true for a FieldCall fill carrying an fcp-item record id", () => {
    expect(isOnsiteEntry(base)).toBe(true);
  });
  it("is false for a header fact (no recordId), a warning, another source, or nothing", () => {
    expect(isOnsiteEntry({ source: "fieldcall", kind: "fill" })).toBe(false);
    expect(isOnsiteEntry({ ...base, kind: "warning" })).toBe(false);
    expect(isOnsiteEntry({ ...base, source: "permit" })).toBe(false);
    expect(isOnsiteEntry({ ...base, recordId: "rec-1" })).toBe(false);
    expect(isOnsiteEntry(undefined)).toBe(false);
    expect(isOnsiteEntry(null)).toBe(false);
  });
});
