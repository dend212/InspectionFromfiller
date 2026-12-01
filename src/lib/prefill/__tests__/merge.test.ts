import { describe, expect, it } from "vitest";
import { LISTING_SEWER_WARNING, mapListingFacts } from "@/lib/prefill/map-facts-to-fields";
import {
  getPath,
  isEmptyValue,
  mergeProposals,
  normalizeFieldPath,
  valuesEqual,
} from "@/lib/prefill/merge";
import type { FieldProvenance, ProposedField, ProvenanceEntry } from "@/lib/prefill/types";
import { getDefaultFormValues } from "@/lib/validators/inspection";
import type { InspectionFormData } from "@/types/inspection";

const NOW = "2026-09-11T10:00:00.000Z";
const OPTS = { runId: "run-1", now: NOW };

function form(patch: (f: InspectionFormData) => void = () => {}): InspectionFormData {
  const f = getDefaultFormValues("Tech") as unknown as InspectionFormData;
  patch(f);
  return f;
}

function proposal(
  fieldPath: string,
  value: ProposedField["value"],
  confidence = 0.9,
  over: Partial<ProposedField> = {},
): ProposedField {
  return {
    fieldPath,
    value,
    kind: "fill",
    provenance: { source: "permit", confidence, explanation: "Permit OW-17-00474 p.1" },
    ...over,
  };
}

function entry(over: Partial<ProvenanceEntry> = {}): ProvenanceEntry {
  return {
    source: "scan",
    state: "prefilled",
    kind: "fill",
    value: "3",
    confidence: 0.8,
    explanation: "Scanned form · Page 1",
    at: "2026-09-10T00:00:00.000Z",
    ...over,
  };
}

describe("normalizeFieldPath", () => {
  it("rewrites bracket indexes to dotted segments", () => {
    expect(normalizeFieldPath("septicTank.tanks[0].tankCapacity")).toBe(
      "septicTank.tanks.0.tankCapacity",
    );
    expect(normalizeFieldPath("facilityInfo.waterSource")).toBe("facilityInfo.waterSource");
  });
});

describe("getPath", () => {
  it("reads nested and array paths in either notation", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
      d.septicTank.tanks = [
        { tankCapacity: "1250" } as InspectionFormData["septicTank"]["tanks"][0],
      ];
    });
    expect(getPath(f, "designFlow.numberOfBedrooms")).toBe("3");
    expect(getPath(f, "septicTank.tanks.0.tankCapacity")).toBe("1250");
    expect(getPath(f, "septicTank.tanks[0].tankCapacity")).toBe("1250");
  });

  it("returns undefined for missing segments and non-objects", () => {
    expect(getPath({ a: 1 }, "a.b")).toBeUndefined();
    expect(getPath(null, "a")).toBeUndefined();
    expect(getPath({ a: { b: null } }, "a.b.c")).toBeUndefined();
  });
});

describe("isEmptyValue", () => {
  it("treats '', whitespace, [], false, null and undefined as empty", () => {
    for (const v of ["", "   ", [], false, null, undefined]) expect(isEmptyValue(v)).toBe(true);
  });
  it("treats '0', 'AZ', true and non-empty arrays as not empty", () => {
    for (const v of ["0", "AZ", true, ["x"]]) expect(isEmptyValue(v)).toBe(false);
  });
});

describe("valuesEqual", () => {
  it("trims strings, compares arrays element-wise, strict otherwise", () => {
    expect(valuesEqual(" 1250 ", "1250")).toBe(true);
    expect(valuesEqual(["a", "b"], ["a", "b"])).toBe(true);
    expect(valuesEqual(["a"], ["a", "b"])).toBe(false);
    expect(valuesEqual(true, true)).toBe(true);
    expect(valuesEqual("1", 1)).toBe(false);
  });
});

describe("mergeProposals", () => {
  it("turns a warning into a suggested entry with an empty value and no fill", () => {
    const warning: ProposedField = {
      fieldPath: "facilityInfo.wastewaterSource",
      value: "",
      kind: "warning",
      provenance: {
        source: "listing",
        confidence: 0.8,
        explanation: 'Listing says "Sewer" — confirm this property is on septic',
      },
    };
    const { fills, provenance } = mergeProposals(form(), {}, [warning], OPTS);
    expect(fills).toEqual([]);
    expect(provenance["facilityInfo.wastewaterSource"]).toMatchObject({
      state: "suggested",
      kind: "warning",
      value: "",
      runId: "run-1",
      at: NOW,
    });
  });

  it("keeps the listing sewer warning when the same listing also carries a homeType (same run)", () => {
    // Regression: the homeType wastewaterSource fill used to follow the warning for the same
    // path and, with one provenance slot per path, silently replaced it.
    const proposals = mapListingFacts({
      provider: "zillow",
      url: "https://www.zillow.com/homedetails/8911-E-Cave-Creek-Rd/7921650_zpid/",
      raw: {},
      sewer: "sewer",
      homeType: "SINGLE_FAMILY",
    });
    const { fills, provenance } = mergeProposals(form(), {}, proposals, OPTS);
    expect(provenance["facilityInfo.wastewaterSource"]).toMatchObject({
      state: "suggested",
      kind: "warning",
      value: "",
      source: "listing",
      explanation: LISTING_SEWER_WARNING,
    });
    expect(fills).toEqual([{ fieldPath: "facilityInfo.facilityType", value: "single_family" }]);
    expect(provenance["facilityInfo.facilityType"]).toMatchObject({
      state: "prefilled",
      value: "single_family",
    });
  });

  it("fills an empty field when confidence meets the threshold", () => {
    const { fills, provenance } = mergeProposals(
      form(),
      {},
      [proposal("designFlow.numberOfBedrooms", "3", 0.75)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: "designFlow.numberOfBedrooms", value: "3" }]);
    expect(provenance["designFlow.numberOfBedrooms"]).toMatchObject({
      source: "permit",
      state: "prefilled",
      kind: "fill",
      value: "3",
      confidence: 0.75,
      runId: "run-1",
      at: NOW,
    });
  });

  it("suggests instead of filling below the threshold", () => {
    const { fills, provenance } = mergeProposals(
      form(),
      {},
      [proposal("designFlow.numberOfBedrooms", "3", 0.61)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["designFlow.numberOfBedrooms"].state).toBe("suggested");
  });

  it("never overwrites a different existing value — it suggests", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "4";
    });
    const { fills, provenance } = mergeProposals(
      f,
      {},
      [proposal("designFlow.numberOfBedrooms", "3", 0.95)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["designFlow.numberOfBedrooms"]).toMatchObject({
      state: "suggested",
      value: "3",
    });
  });

  it("records a prefilled entry without a fill when the field already holds the proposed value", () => {
    const f = form((d) => {
      d.facilityInfo.facilityName = "JOHN DOE";
    });
    const { fills, provenance } = mergeProposals(
      f,
      {},
      [proposal("facilityInfo.facilityName", "JOHN DOE", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["facilityInfo.facilityName"].state).toBe("prefilled");
  });

  it("drops a differing proposal for a verified field — the user confirmed the value", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
    });
    const before = entry({ state: "verified" });
    const existing: FieldProvenance = { "designFlow.numberOfBedrooms": before };
    const { fills, provenance } = mergeProposals(
      f,
      existing,
      [proposal("designFlow.numberOfBedrooms", "5", 0.99)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["designFlow.numberOfBedrooms"]).toBe(before);
  });

  it("drops a warning for a verified field too", () => {
    const f = form((d) => {
      d.facilityInfo.wastewaterSource = "septic";
    });
    const before = entry({ state: "verified", value: "septic" });
    const existing: FieldProvenance = { "facilityInfo.wastewaterSource": before };
    const warning = proposal("facilityInfo.wastewaterSource", "", 0.8, { kind: "warning" });
    const { fills, provenance } = mergeProposals(f, existing, [warning], OPTS);
    expect(fills).toEqual([]);
    expect(provenance["facilityInfo.wastewaterSource"]).toBe(before);
  });

  it("turns a differing proposal for an edited field into a suggestion that remembers the edited entry", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
    });
    const before = entry({ state: "edited", value: "2", confidence: 0.8 });
    const existing: FieldProvenance = { "designFlow.numberOfBedrooms": before };
    const { fills, provenance } = mergeProposals(
      f,
      existing,
      [proposal("designFlow.numberOfBedrooms", "5", 0.99)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["designFlow.numberOfBedrooms"]).toEqual({
      source: "permit",
      state: "suggested",
      kind: "fill",
      value: "5",
      confidence: 0.99,
      explanation: "Permit OW-17-00474 p.1",
      runId: "run-1",
      at: NOW,
      prior: before,
    });
  });

  it("a warning on an edited field attaches to the edited entry instead of parking it behind a chip", () => {
    const f = form((d) => {
      d.facilityInfo.wastewaterSource = "septic";
    });
    const before = entry({ state: "edited", value: "sewer" });
    const existing: FieldProvenance = { "facilityInfo.wastewaterSource": before };
    const warning = proposal("facilityInfo.wastewaterSource", "", 0.8, { kind: "warning" });
    const { fills, provenance } = mergeProposals(f, existing, [warning], OPTS);
    expect(fills).toEqual([]);
    expect(provenance["facilityInfo.wastewaterSource"]).toEqual({
      ...before,
      warning: "Permit OW-17-00474 p.1",
    });
  });

  describe("warning on a prefilled field (audit 5.1 — one provenance slot per path)", () => {
    const SEWER = proposal("facilityInfo.wastewaterSource", "", 0.8, {
      kind: "warning",
      provenance: { source: "listing", confidence: 0.8, explanation: LISTING_SEWER_WARNING },
    });
    const PUC = proposal("facilityInfo.wastewaterSource", "residential", 0.95, {
      provenance: {
        source: "assessor",
        confidence: 0.95,
        explanation: "Maricopa County Assessor · property use code 0141 (single family residence)",
      },
    });

    it.each([
      ["fill then warning", [PUC, SEWER]],
      ["warning then fill", [SEWER, PUC]],
    ])("%s → one prefilled entry that carries the warning", (_order, proposals) => {
      const { fills, provenance } = mergeProposals(form(), {}, proposals, OPTS);
      expect(fills).toEqual([{ fieldPath: "facilityInfo.wastewaterSource", value: "residential" }]);
      expect(provenance["facilityInfo.wastewaterSource"]).toEqual({
        source: "assessor",
        state: "prefilled",
        kind: "fill",
        value: "residential",
        confidence: 0.95,
        explanation: "Maricopa County Assessor · property use code 0141 (single family residence)",
        runId: "run-1",
        at: NOW,
        warning: LISTING_SEWER_WARNING,
      });
    });

    it("attaches to a below-threshold suggestion from the same merge as well", () => {
      const chip = proposal("facilityInfo.wastewaterSource", "residential", 0.7, {
        provenance: {
          source: "listing",
          confidence: 0.7,
          explanation: "Zillow lists the home as Townhouse",
        },
      });
      const { fills, provenance } = mergeProposals(form(), {}, [SEWER, chip], OPTS);
      expect(fills).toEqual([]);
      expect(provenance["facilityInfo.wastewaterSource"]).toMatchObject({
        state: "suggested",
        kind: "fill",
        value: "residential",
        warning: LISTING_SEWER_WARNING,
      });
    });

    it("attaches to a prefilled entry from an earlier run", () => {
      const f = form((d) => {
        d.facilityInfo.wastewaterSource = "residential";
      });
      const before = entry({
        source: "assessor",
        value: "residential",
        confidence: 0.95,
        runId: "run-0",
      });
      const { fills, provenance } = mergeProposals(
        f,
        { "facilityInfo.wastewaterSource": before },
        [SEWER],
        OPTS,
      );
      expect(fills).toEqual([]);
      expect(provenance["facilityInfo.wastewaterSource"]).toEqual({
        ...before,
        warning: LISTING_SEWER_WARNING,
      });
    });

    describe("a warning an earlier run attached goes stale when the next run does not raise it (e2e follow-up)", () => {
      const RUN2 = { runId: "run-2", now: "2026-09-12T10:00:00.000Z" };

      function afterRun1() {
        const f = form();
        const run1 = mergeProposals(f, {}, [PUC, SEWER], OPTS);
        for (const fill of run1.fills) f.facilityInfo.wastewaterSource = fill.value as string;
        expect(run1.provenance["facilityInfo.wastewaterSource"]).toMatchObject({
          state: "prefilled",
          warning: LISTING_SEWER_WARNING,
        });
        return { f, provenance: run1.provenance };
      }

      it("run 2 re-proposes the same fill without the warning → the carried-over entry loses `warning`", () => {
        const { f, provenance } = afterRun1();
        const run2 = mergeProposals(f, provenance, [PUC], RUN2);
        expect(run2.fills).toEqual([]);
        const entry = run2.provenance["facilityInfo.wastewaterSource"];
        expect(entry).not.toHaveProperty("warning");
        // otherwise the no-op path: run 1's entry stands (same value, no better confidence)
        expect(entry).toEqual({
          source: "assessor",
          state: "prefilled",
          kind: "fill",
          value: "residential",
          confidence: 0.95,
          explanation:
            "Maricopa County Assessor · property use code 0141 (single family residence)",
          runId: "run-1",
          at: NOW,
        });
      });

      it("run 2 re-proposes the same fill AND the warning → the warning stays (either order)", () => {
        for (const proposals of [
          [PUC, SEWER],
          [SEWER, PUC],
        ]) {
          const { f, provenance } = afterRun1();
          const run2 = mergeProposals(f, provenance, proposals, RUN2);
          expect(run2.provenance["facilityInfo.wastewaterSource"]).toMatchObject({
            state: "prefilled",
            runId: "run-1",
            warning: LISTING_SEWER_WARNING,
          });
        }
      });

      it("run 2 with a higher-confidence fill and no warning → the new entry has no warning either", () => {
        const { f, provenance } = afterRun1();
        const better = { ...PUC, provenance: { ...PUC.provenance, confidence: 0.99 } };
        const run2 = mergeProposals(f, provenance, [better], RUN2);
        expect(run2.provenance["facilityInfo.wastewaterSource"]).toMatchObject({
          runId: "run-2",
          confidence: 0.99,
        });
        expect(run2.provenance["facilityInfo.wastewaterSource"]).not.toHaveProperty("warning");
      });

      it("a prefilled entry with no warning is returned as-is on the no-op path (no spurious copy)", () => {
        const f = form((d) => {
          d.facilityInfo.wastewaterSource = "residential";
        });
        const before = entry({
          source: "assessor",
          value: "residential",
          confidence: 0.95,
          runId: "run-0",
        });
        const run2 = mergeProposals(f, { "facilityInfo.wastewaterSource": before }, [PUC], RUN2);
        expect(run2.provenance["facilityInfo.wastewaterSource"]).toBe(before);
      });
    });

    it("a warning alone is still a warning-only suggested entry (unchanged)", () => {
      const { fills, provenance } = mergeProposals(form(), {}, [SEWER], OPTS);
      expect(fills).toEqual([]);
      expect(provenance["facilityInfo.wastewaterSource"]).toMatchObject({
        state: "suggested",
        kind: "warning",
        value: "",
        explanation: LISTING_SEWER_WARNING,
      });
      expect(provenance["facilityInfo.wastewaterSource"]).not.toHaveProperty("warning");
    });

    it("a repeated warning-only entry is replaced, not stacked", () => {
      const before = entry({
        source: "listing",
        state: "suggested",
        kind: "warning",
        value: "",
        explanation: LISTING_SEWER_WARNING,
        runId: "run-0",
      });
      const { provenance } = mergeProposals(
        form(),
        { "facilityInfo.wastewaterSource": before },
        [SEWER],
        OPTS,
      );
      expect(provenance["facilityInfo.wastewaterSource"]).toMatchObject({
        kind: "warning",
        runId: "run-1",
      });
      expect(provenance["facilityInfo.wastewaterSource"]).not.toHaveProperty("warning");
    });

    it("a verified entry still drops the warning, in either order with a fill", () => {
      const f = form((d) => {
        d.facilityInfo.wastewaterSource = "residential";
      });
      const before = entry({ state: "verified", value: "residential" });
      for (const proposals of [
        [PUC, SEWER],
        [SEWER, PUC],
      ]) {
        const { fills, provenance } = mergeProposals(
          f,
          { "facilityInfo.wastewaterSource": before },
          proposals,
          OPTS,
        );
        expect(fills).toEqual([]);
        expect(provenance["facilityInfo.wastewaterSource"]).toBe(before);
      }
    });

    it("the real listing + assessor proposals for a sewer listing land as Residential with the sewer warning", () => {
      const listingProposals = mapListingFacts({
        provider: "zillow",
        url: "https://www.zillow.com/homedetails/8911-E-Cave-Creek-Rd/7921650_zpid/",
        raw: {},
        sewer: "sewer",
        homeType: "SINGLE_FAMILY",
      });
      const { fills, provenance } = mergeProposals(form(), {}, [...listingProposals, PUC], OPTS);
      expect(fills).toEqual(
        expect.arrayContaining([
          { fieldPath: "facilityInfo.wastewaterSource", value: "residential" },
          { fieldPath: "facilityInfo.facilityType", value: "single_family" },
        ]),
      );
      expect(provenance["facilityInfo.wastewaterSource"]).toMatchObject({
        state: "prefilled",
        kind: "fill",
        source: "assessor",
        value: "residential",
        warning: LISTING_SEWER_WARNING,
      });
    });
  });

  it("a further run keeps the remembered edited entry behind a fresh suggestion (never nests priors)", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
    });
    const edited = entry({ state: "edited", value: "2", confidence: 0.8 });
    const existing: FieldProvenance = {
      "designFlow.numberOfBedrooms": {
        ...entry({
          source: "permit",
          state: "suggested",
          value: "5",
          confidence: 0.99,
          runId: "run-0",
        }),
        prior: edited,
      },
    };
    const { fills, provenance } = mergeProposals(
      f,
      existing,
      [proposal("designFlow.numberOfBedrooms", "6", 0.9)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["designFlow.numberOfBedrooms"]).toMatchObject({
      state: "suggested",
      value: "6",
      runId: "run-1",
      prior: edited,
    });
    expect(provenance["designFlow.numberOfBedrooms"].prior).not.toHaveProperty("prior");
  });

  it("a suggestion that remembers an edited entry is left alone when the proposal matches the user's value", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
    });
    const before: ProvenanceEntry = {
      ...entry({ source: "permit", state: "suggested", value: "5", runId: "run-0" }),
      prior: entry({ state: "edited", value: "2" }),
    };
    const existing: FieldProvenance = { "designFlow.numberOfBedrooms": before };
    const { fills, provenance } = mergeProposals(
      f,
      existing,
      [proposal("designFlow.numberOfBedrooms", "3", 0.99)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["designFlow.numberOfBedrooms"]).toBe(before);
  });

  it("re-running with the same proposals is a no-op for every untouched state (pinning)", () => {
    // Mirrors the e2e re-run: identical proposals at identical confidence must not demote
    // an untouched prefilled entry or a verified one to "suggested", and must fill nothing.
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
      d.facilityInfo.facilityAge = "26";
    });
    const existing: FieldProvenance = {
      "designFlow.numberOfBedrooms": entry({ value: "3", confidence: 0.99, source: "permit" }),
      "facilityInfo.facilityAge": entry({
        state: "verified",
        value: "26",
        confidence: 0.99,
        source: "permit",
      }),
    };
    const rerun = [
      proposal("designFlow.numberOfBedrooms", "3", 0.99),
      proposal("facilityInfo.facilityAge", "26", 0.99),
    ];
    const { fills, provenance } = mergeProposals(f, existing, rerun, { runId: "run-2", now: NOW });
    expect(fills).toEqual([]);
    expect(provenance).toEqual(existing);
    for (const key of Object.keys(existing)) expect(provenance[key]).toBe(existing[key]);
  });

  it("leaves a verified or edited field alone when the proposal matches what it already holds", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = " 3 ";
    });
    for (const state of ["verified", "edited"] as const) {
      const before = entry({ state });
      const existing: FieldProvenance = { "designFlow.numberOfBedrooms": before };
      const { fills, provenance } = mergeProposals(
        f,
        existing,
        [proposal("designFlow.numberOfBedrooms", "3", 0.99)],
        OPTS,
      );
      expect(fills).toEqual([]);
      expect(provenance["designFlow.numberOfBedrooms"]).toBe(before);
    }
  });

  it("replaces a prefilled entry with a higher-confidence proposal while the value is still ours", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
    });
    const existing: FieldProvenance = {
      "designFlow.numberOfBedrooms": entry({ value: "3", confidence: 0.8 }),
    };
    const { fills, provenance } = mergeProposals(
      f,
      existing,
      [proposal("designFlow.numberOfBedrooms", "4", 0.95)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: "designFlow.numberOfBedrooms", value: "4" }]);
    expect(provenance["designFlow.numberOfBedrooms"]).toMatchObject({
      source: "permit",
      state: "prefilled",
      value: "4",
      confidence: 0.95,
    });
  });

  it("leaves a prefilled entry untouched when the same value arrives with no better confidence", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "3";
    });
    const old = entry({ value: "3", confidence: 0.8 });
    const existing: FieldProvenance = { "designFlow.numberOfBedrooms": old };
    for (const confidence of [0.8, 0.76]) {
      const { fills, provenance } = mergeProposals(
        f,
        existing,
        [proposal("designFlow.numberOfBedrooms", "3", confidence)],
        OPTS,
      );
      expect(fills).toEqual([]);
      expect(provenance["designFlow.numberOfBedrooms"]).toBe(old);
    }
  });

  it("suggests when a prefilled field was changed by the user since", () => {
    const f = form((d) => {
      d.designFlow.numberOfBedrooms = "6";
    });
    const existing: FieldProvenance = {
      "designFlow.numberOfBedrooms": entry({ value: "3", confidence: 0.8 }),
    };
    const { fills, provenance } = mergeProposals(
      f,
      existing,
      [proposal("designFlow.numberOfBedrooms", "4", 0.99)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["designFlow.numberOfBedrooms"].state).toBe("suggested");
  });

  it("re-evaluates an existing suggestion and fills once the field is empty", () => {
    const existing: FieldProvenance = {
      "designFlow.numberOfBedrooms": entry({ state: "suggested", value: "3" }),
    };
    const { fills, provenance } = mergeProposals(
      form(),
      existing,
      [proposal("designFlow.numberOfBedrooms", "3", 0.9)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: "designFlow.numberOfBedrooms", value: "3" }]);
    expect(provenance["designFlow.numberOfBedrooms"].state).toBe("prefilled");
  });

  it("normalises bracket paths in keys and fills", () => {
    const f = form((d) => {
      d.septicTank.tanks = [{} as InspectionFormData["septicTank"]["tanks"][0]];
    });
    const { fills, provenance } = mergeProposals(
      f,
      {},
      [proposal("septicTank.tanks[0].tankCapacity", "1250", 0.9)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: "septicTank.tanks.0.tankCapacity", value: "1250" }]);
    expect(Object.keys(provenance)).toEqual(["septicTank.tanks.0.tankCapacity"]);
  });

  it("does not mutate its inputs", () => {
    const existing: FieldProvenance = { "facilityInfo.waterSource": entry({ value: "well" }) };
    const snapshot = JSON.stringify(existing);
    mergeProposals(form(), existing, [proposal("designFlow.numberOfBedrooms", "3")], OPTS);
    expect(JSON.stringify(existing)).toBe(snapshot);
  });

  it("uses the current time when opts.now is omitted", () => {
    const before = Date.now();
    const { provenance } = mergeProposals(
      form(),
      {},
      [proposal("designFlow.numberOfBedrooms", "3")],
      {
        runId: "run-2",
      },
    );
    const at = Date.parse(provenance["designFlow.numberOfBedrooms"].at);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(provenance["designFlow.numberOfBedrooms"].runId).toBe("run-2");
  });
});

describe("secondary (Workiz) slots — spec §6.2 / §6.3", () => {
  const SECONDARY_SELLER: ProvenanceEntry = {
    source: "workiz",
    state: "suggested",
    kind: "fill",
    value: "Test Client",
    confidence: 0.6,
    explanation: "Workiz client (job #4696)",
    at: "2026-10-12T17:04:05.000Z",
  };
  const ASSESSOR_OWNER: ProposedField = {
    fieldPath: "facilityInfo.sellerName",
    value: "OWNER OF RECORD",
    kind: "fill",
    provenance: {
      source: "assessor",
      confidence: 1,
      explanation: "Maricopa County Assessor · parcel 123-45-678",
    },
  };

  it("passes secondary.* entries through byte-for-byte whether the primary is filled, suggested or edited", () => {
    const secondaries: FieldProvenance = {
      "secondary.facilityInfo.sellerName": SECONDARY_SELLER,
      "secondary.facilityInfo.waterSource": {
        ...SECONDARY_SELLER,
        value: "private_well",
        confidence: 0.85,
      },
    };
    // filled (empty field → fill)
    const filled = mergeProposals(form(), { ...secondaries }, [ASSESSOR_OWNER], OPTS);
    // suggested (field holds another value)
    const suggested = mergeProposals(
      form((f) => {
        f.facilityInfo.sellerName = "Someone Else";
      }),
      { ...secondaries },
      [ASSESSOR_OWNER],
      OPTS,
    );
    // edited
    const edited = mergeProposals(
      form((f) => {
        f.facilityInfo.sellerName = "Typed Name";
      }),
      {
        ...secondaries,
        "facilityInfo.sellerName": entry({ state: "edited", value: "Typed Name" }),
      },
      [ASSESSOR_OWNER],
      OPTS,
    );
    for (const result of [filled, suggested, edited]) {
      expect(result.provenance["secondary.facilityInfo.sellerName"]).toBe(
        secondaries["secondary.facilityInfo.sellerName"],
      );
      expect(result.provenance["secondary.facilityInfo.waterSource"]).toBe(
        secondaries["secondary.facilityInfo.waterSource"],
      );
      expect(result.fills.some((f) => f.fieldPath.startsWith("secondary."))).toBe(false);
    }
    expect(filled.provenance["facilityInfo.sellerName"].state).toBe("prefilled");
    expect(suggested.provenance["facilityInfo.sellerName"].state).toBe("suggested");
    expect(edited.provenance["facilityInfo.sellerName"].state).toBe("suggested");
  });

  it("regression: an accepted Workiz seller name (edited, source workiz) survives the assessor owner at 1.0", () => {
    const accepted: ProvenanceEntry = { ...SECONDARY_SELLER, state: "edited" };
    const { fills, provenance } = mergeProposals(
      form((f) => {
        f.facilityInfo.sellerName = "Test Client";
      }),
      {
        "facilityInfo.sellerName": accepted,
        "secondary.facilityInfo.sellerName": SECONDARY_SELLER,
      },
      [ASSESSOR_OWNER],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance["facilityInfo.sellerName"]).toMatchObject({
      source: "assessor",
      state: "suggested",
      value: "OWNER OF RECORD",
      prior: accepted,
    });
    expect(provenance["secondary.facilityInfo.sellerName"]).toBe(SECONDARY_SELLER);
  });
});

describe("on-site FieldCall answers (spec 4.7)", () => {
  const CAP = "septicTank.tanks.0.tankCapacity";
  const BASIS = "septicTank.tanks.0.capacityBasis";
  const ITEM = "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
  const onsite = (over: Partial<ProvenanceEntry> = {}): ProvenanceEntry => ({
    source: "fieldcall",
    state: "prefilled",
    kind: "fill",
    value: "1000",
    confidence: 1,
    explanation: "From the FieldCall on-site checklist (J260176)",
    recordId: ITEM,
    at: "2026-12-11T10:00:00.000Z",
    ...over,
  });
  const tankForm = (cap = "1000", basis = "estimate") =>
    form((d) => {
      d.septicTank.tanks = [
        { tankCapacity: cap, capacityBasis: basis } as InspectionFormData["septicTank"]["tanks"][0],
      ];
    });

  it("1. a permit proposing the same value leaves entry and form untouched, no fill", () => {
    const prov: FieldProvenance = { [CAP]: onsite() };
    const { fills, provenance } = mergeProposals(
      tankForm(),
      prov,
      [proposal(CAP, "1000", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP]).toEqual(onsite());
  });

  it("2. a permit proposing 1500 becomes a suggestion with the on-site entry as prior, no fill", () => {
    const prov: FieldProvenance = { [CAP]: onsite() };
    const { fills, provenance } = mergeProposals(
      tankForm(),
      prov,
      [proposal(CAP, "1500", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP]).toMatchObject({ state: "suggested", value: "1500", source: "permit" });
    expect(provenance[CAP].prior).toEqual(onsite());
  });

  it("3. a later run proposing 1250 while parked keeps a single, un-nested prior", () => {
    const prov: FieldProvenance = { [CAP]: onsite() };
    const first = mergeProposals(tankForm(), prov, [proposal(CAP, "1500", 1)], OPTS);
    const second = mergeProposals(tankForm(), first.provenance, [proposal(CAP, "1250", 1)], OPTS);
    expect(second.fills).toEqual([]);
    expect(second.provenance[CAP]).toMatchObject({ state: "suggested", value: "1250" });
    expect(second.provenance[CAP].prior).toEqual(onsite());
    expect((second.provenance[CAP].prior as ProvenanceEntry).prior).toBeUndefined();
  });

  it("4. a 0.5-confidence proposal also parks as a chip (the rule runs before the threshold)", () => {
    const { fills, provenance } = mergeProposals(
      tankForm(),
      { [CAP]: onsite() },
      [proposal(CAP, "1500", 0.5)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP]).toMatchObject({ state: "suggested", value: "1500" });
    expect(provenance[CAP].prior).toEqual(onsite());
  });

  it("5. a verified on-site entry drops the proposal", () => {
    const prov: FieldProvenance = { [CAP]: onsite({ state: "verified" }) };
    const { fills, provenance } = mergeProposals(
      tankForm(),
      prov,
      [proposal(CAP, "1500", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP]).toEqual(onsite({ state: "verified" }));
  });

  it("6. a FieldCall header fact (no recordId) is replaced by an assessor proposal at 1.0", () => {
    const addr = "facilityInfo.facilityAddress";
    const header = onsite({ value: "4821 E Cactus Rd", confidence: 0.9, recordId: undefined });
    const f = form((d) => {
      d.facilityInfo.facilityAddress = "4821 E Cactus Rd";
    });
    const { provenance } = mergeProposals(
      f,
      { [addr]: header },
      [
        proposal(addr, "4821 E Cactus Rd", 1, {
          provenance: { source: "assessor", confidence: 1, explanation: "Assessor" },
        }),
      ],
      OPTS,
    );
    expect(provenance[addr]).toMatchObject({
      source: "assessor",
      state: "prefilled",
      confidence: 1,
    });
    expect(provenance[addr].prior).toBeUndefined();
  });

  it("7. capacityBasis estimate (on-site recordId) + permit_document becomes a chip with prior", () => {
    const prov: FieldProvenance = { [BASIS]: onsite({ value: "estimate" }) };
    const { fills, provenance } = mergeProposals(
      tankForm(),
      prov,
      [proposal(BASIS, "permit_document", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[BASIS]).toMatchObject({ state: "suggested", value: "permit_document" });
    expect(provenance[BASIS].prior).toEqual(onsite({ value: "estimate" }));
  });

  it("8. a warning proposal on a parked on-site path rides on the suggested entry", () => {
    const parked = mergeProposals(
      tankForm(),
      { [CAP]: onsite() },
      [proposal(CAP, "1500", 1)],
      OPTS,
    );
    const warned = mergeProposals(
      tankForm(),
      parked.provenance,
      [
        {
          fieldPath: CAP,
          value: "",
          kind: "warning",
          provenance: { source: "permit", confidence: 1, explanation: "Check the size" },
        },
      ],
      OPTS,
    );
    expect(warned.provenance[CAP]).toMatchObject({
      state: "suggested",
      value: "1500",
      warning: "Check the size",
    });
    expect(warned.provenance[CAP].prior).toEqual(onsite());
  });

  it("an on-site warning-only entry (not a fill) is not protected: the permit fills and keeps the tech's warning", () => {
    const warnOnly: ProvenanceEntry = {
      source: "fieldcall",
      state: "suggested",
      kind: "warning",
      value: "",
      confidence: 1,
      explanation: "Tech couldn't tell the water source on site",
      at: NOW,
    };
    const path = "facilityInfo.waterSource";
    const { fills, provenance } = mergeProposals(
      form(),
      { [path]: warnOnly },
      [proposal(path, "municipal", 1)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: path, value: "municipal" }]);
    expect(provenance[path]).toMatchObject({
      state: "prefilled",
      source: "permit",
      warning: "Tech couldn't tell the water source on site",
    });
  });

  it("a fieldcall fill with a different recordId prefix is not protected (only fcp-item: counts)", () => {
    const { provenance } = mergeProposals(
      tankForm(),
      { [CAP]: onsite({ recordId: "rec-9" }) },
      [proposal(CAP, "1500", 1)],
      OPTS,
    );
    // existing prefilled rule: confidence 1 > 1? no -> value differs -> suggest, but with no prior
    expect(provenance[CAP].prior).toBeUndefined();
  });
});

describe("on-site 'can't tell the tank size' followed by a permit (review item 4)", () => {
  const CAP = "septicTank.tanks.0.tankCapacity";
  const BASIS = "septicTank.tanks.0.capacityBasis";
  const REASON = "septicTank.tanks.0.capacityNotDeterminedReason";
  const ITEM = "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
  const basisEntry = (over: Partial<ProvenanceEntry> = {}): ProvenanceEntry => ({
    source: "fieldcall",
    state: "prefilled",
    kind: "fill",
    value: "not_determined",
    confidence: 1,
    explanation: "From the FieldCall on-site checklist (J260176)",
    recordId: ITEM,
    at: "2026-12-11T10:00:00.000Z",
    ...over,
  });
  const undeterminedForm = () =>
    form((d) => {
      d.septicTank.tanks = [
        {
          tankCapacity: "",
          capacityBasis: "not_determined",
          capacityNotDeterminedReason: "Could not be determined on site",
        } as InspectionFormData["septicTank"]["tanks"][0],
      ];
    });

  it("a permit capacity and basis become chips, nothing is filled, the on-site basis is parked", () => {
    const { fills, provenance } = mergeProposals(
      undeterminedForm(),
      { [BASIS]: basisEntry() },
      [proposal(CAP, "1000", 1), proposal(BASIS, "permit_document", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP]).toMatchObject({ state: "suggested", value: "1000", source: "permit" });
    expect(provenance[BASIS]).toMatchObject({ state: "suggested", value: "permit_document" });
    expect(provenance[BASIS].prior).toEqual(basisEntry());
  });

  it("a permit capacity alone (no basis proposal) is still a chip, never a silent fill", () => {
    const { fills, provenance } = mergeProposals(
      undeterminedForm(),
      { [BASIS]: basisEntry() },
      [proposal(CAP, "1000", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP]).toMatchObject({ state: "suggested", value: "1000" });
  });

  it("the order of the two proposals does not matter", () => {
    const { fills, provenance } = mergeProposals(
      undeterminedForm(),
      { [BASIS]: basisEntry() },
      [proposal(BASIS, "permit_document", 1), proposal(CAP, "1000", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP].state).toBe("suggested");
  });

  it("a verified on-site 'not determined' basis also holds the capacity as a chip", () => {
    const { fills, provenance } = mergeProposals(
      undeterminedForm(),
      { [BASIS]: basisEntry({ state: "verified" }) },
      [proposal(CAP, "1000", 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[CAP].state).toBe("suggested");
  });

  it("once the office changed the basis (edited, now an estimate) the capacity fills as usual", () => {
    const f = form((d) => {
      d.septicTank.tanks = [
        {
          tankCapacity: "",
          capacityBasis: "estimate",
        } as InspectionFormData["septicTank"]["tanks"][0],
      ];
    });
    const { fills, provenance } = mergeProposals(
      f,
      { [BASIS]: basisEntry({ state: "edited", value: "estimate" }) },
      [proposal(CAP, "1000", 1)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: CAP, value: "1000" }]);
    expect(provenance[CAP].state).toBe("prefilled");
  });

  describe("whatever the provenance, a form basis of 'not determined' holds the capacity (fix round 3, item 4a)", () => {
    const held = (initial: Parameters<typeof mergeProposals>[1]) => {
      const { fills, provenance } = mergeProposals(
        undeterminedForm(),
        initial,
        [proposal(CAP, "1000", 1)],
        OPTS,
      );
      expect(fills).toEqual([]);
      expect(provenance[CAP]).toMatchObject({ state: "suggested", value: "1000" });
    };
    it("the on-site entry was edited away and back (state edited)", () => {
      held({ [BASIS]: basisEntry({ state: "edited" }) });
    });
    it("someone chose 'Not determined' by hand: no provenance entry at all", () => {
      held({});
    });
    it("a basis from another source (a scan)", () => {
      held({ [BASIS]: basisEntry({ source: "scan", recordId: undefined }) });
    });
    it("a basis entry that says something else but the form says 'not determined'", () => {
      held({ [BASIS]: basisEntry({ state: "edited", value: "estimate" }) });
    });
    it("an already identical capacity is left alone, not turned into a chip", () => {
      const f = form((d) => {
        d.septicTank.tanks = [
          {
            tankCapacity: "1000",
            capacityBasis: "not_determined",
          } as InspectionFormData["septicTank"]["tanks"][0],
        ];
      });
      const { provenance } = mergeProposals(f, {}, [proposal(CAP, "1000", 1)], OPTS);
      expect(provenance[CAP]).toBeUndefined();
    });
    it("a basis that is not 'not determined' in the form still lets the capacity fill", () => {
      const f = form((d) => {
        d.septicTank.tanks = [
          { tankCapacity: "", capacityBasis: "" } as InspectionFormData["septicTank"]["tanks"][0],
        ];
      });
      const { fills } = mergeProposals(f, {}, [proposal(CAP, "1000", 1)], OPTS);
      expect(fills).toEqual([{ fieldPath: CAP, value: "1000" }]);
    });
  });

  it("other tanks are not held back by tank 0's answer", () => {
    const t1 = "septicTank.tanks.1.tankCapacity";
    const { fills } = mergeProposals(
      undeterminedForm(),
      { [BASIS]: basisEntry() },
      [proposal(t1, "500", 1)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: t1, value: "500" }]);
  });

  it("the reason entry is untouched by the merge", () => {
    const reason = basisEntry({ value: "Could not be determined on site" });
    const { provenance } = mergeProposals(
      undeterminedForm(),
      { [BASIS]: basisEntry(), [REASON]: reason },
      [proposal(CAP, "1000", 1), proposal(BASIS, "permit_document", 1)],
      OPTS,
    );
    expect(provenance[REASON]).toEqual(reason);
  });
});

describe("on-site warning-only entries followed by a permit fill (review item 5)", () => {
  const warnOnly = (text: string): ProvenanceEntry => ({
    source: "fieldcall",
    state: "suggested",
    kind: "warning",
    value: "",
    confidence: 1,
    explanation: text,
    at: NOW,
  });
  const cases: Array<[string, string, string, string]> = [
    [
      "facilityInfo.waterSource",
      "municipal",
      "Tech couldn't tell the water source on site",
      "water source",
    ],
    [
      "facilityInfo.septicTankCondition",
      "operational",
      "Tech couldn't inspect the tank on site",
      "tank condition",
    ],
    [
      "facilityInfo.disposalWorksCondition",
      "operational",
      "Tech couldn't inspect the drainfield on site",
      "drainfield condition",
    ],
  ];

  it.each(
    cases,
  )("%s: the permit value is filled and carries the tech's warning (%s)", (path, value, text) => {
    const { fills, provenance } = mergeProposals(
      form(),
      { [path]: warnOnly(text) },
      [proposal(path, value, 1)],
      OPTS,
    );
    expect(fills).toEqual([{ fieldPath: path, value }]);
    expect(provenance[path]).toMatchObject({
      state: "prefilled",
      source: "permit",
      kind: "fill",
      warning: text,
    });
  });

  it("a low-confidence proposal becomes a chip that still carries the tech's warning", () => {
    const path = "facilityInfo.waterSource";
    const text = "Tech couldn't tell the water source on site";
    const { fills, provenance } = mergeProposals(
      form(),
      { [path]: warnOnly(text) },
      [proposal(path, "municipal", 0.5)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[path]).toMatchObject({ state: "suggested", warning: text });
  });

  it("the carried warning survives a re-run of the same proposal (it is not stale)", () => {
    const path = "facilityInfo.waterSource";
    const text = "Tech couldn't tell the water source on site";
    const f = form((d) => {
      d.facilityInfo.waterSource = "municipal";
    });
    const first = mergeProposals(
      f,
      { [path]: warnOnly(text) },
      [proposal(path, "municipal", 1)],
      OPTS,
    );
    const again = mergeProposals(f, first.provenance, [proposal(path, "municipal", 1)], OPTS);
    expect(again.provenance[path].warning).toBe(text);
  });

  it("a different warning raised by the permit is added to the tech's, not replacing it", () => {
    const path = "facilityInfo.waterSource";
    const text = "Tech couldn't tell the water source on site";
    const { provenance } = mergeProposals(
      form(),
      { [path]: warnOnly(text) },
      [
        proposal(path, "municipal", 1),
        {
          fieldPath: path,
          value: "",
          kind: "warning",
          provenance: { source: "permit", confidence: 1, explanation: "Check the water source" },
        },
      ],
      OPTS,
    );
    expect(provenance[path].warning).toContain(text);
    expect(provenance[path].warning).toContain("Check the water source");
  });
});

describe("on-site baffle arrays (review item 11)", () => {
  const PATH_ = "septicTank.tanks.0.inletBaffleCondition";
  const onsite: ProvenanceEntry = {
    source: "fieldcall",
    state: "prefilled",
    kind: "fill",
    value: ["present", "operational"],
    confidence: 1,
    explanation: "From the FieldCall on-site checklist (J260176)",
    recordId: "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
    at: "2026-12-11T10:00:00.000Z",
  };
  const baffleForm = (value: string[]) =>
    form((d) => {
      d.septicTank.tanks = [
        { inletBaffleCondition: value } as unknown as InspectionFormData["septicTank"]["tanks"][0],
      ];
    });

  it("the same tokens in a different order only become a chip: no fill, the on-site entry is parked", () => {
    const proposed = ["operational", "present"];
    const { fills, provenance } = mergeProposals(
      baffleForm(["present", "operational"]),
      { [PATH_]: onsite },
      [proposal(PATH_, proposed, 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[PATH_]).toMatchObject({ state: "suggested", value: proposed });
    expect(provenance[PATH_].prior).toEqual(onsite);
  });

  it("an identical array leaves the on-site entry as it is", () => {
    const { fills, provenance } = mergeProposals(
      baffleForm(["present", "operational"]),
      { [PATH_]: onsite },
      [proposal(PATH_, ["present", "operational"], 1)],
      OPTS,
    );
    expect(fills).toEqual([]);
    expect(provenance[PATH_]).toEqual(onsite);
  });
});

describe("the tech's 'couldn't' warning is never lost (fix round 3, item 5)", () => {
  const PATH_ = "facilityInfo.waterSource";
  const text = "Tech couldn't tell the water source on site";
  const warnOnly = (): ProvenanceEntry => ({
    source: "fieldcall",
    state: "suggested",
    kind: "warning",
    value: "",
    confidence: 1,
    explanation: text,
    recordId: "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
    at: NOW,
  });
  const withValue = (v: string) =>
    form((d) => {
      d.facilityInfo.waterSource = v;
    });

  describe("(a) a second run with higher confidence", () => {
    it.each([
      ["the same value", "municipal"],
      ["a different value", "private_company"],
    ])("over a fill that carries the warning: %s keeps it", (_n, second) => {
      const first = mergeProposals(
        form(),
        { [PATH_]: warnOnly() },
        [proposal(PATH_, "municipal", 0.85)],
        OPTS,
      );
      expect(first.provenance[PATH_].warning).toBe(text);
      const again = mergeProposals(
        withValue("municipal"),
        first.provenance,
        [proposal(PATH_, second, 1)],
        { runId: "run-2", now: NOW },
      );
      expect(again.provenance[PATH_].warning).toBe(text);
    });
    it("over a chip that carries the warning, the replaced chip keeps it", () => {
      const first = mergeProposals(
        form(),
        { [PATH_]: warnOnly() },
        [proposal(PATH_, "municipal", 0.5)],
        OPTS,
      );
      const again = mergeProposals(form(), first.provenance, [proposal(PATH_, "municipal", 0.6)], {
        runId: "run-2",
        now: NOW,
      });
      expect(again.provenance[PATH_]).toMatchObject({ state: "suggested", warning: text });
    });
    it("over an edited entry (parked as prior), the new chip keeps it", () => {
      const edited: ProvenanceEntry = {
        ...entry({ source: "permit", state: "edited", value: "municipal" }),
        warning: text,
      };
      const { provenance } = mergeProposals(
        withValue("municipal"),
        { [PATH_]: edited },
        [proposal(PATH_, "private_company", 1)],
        OPTS,
      );
      expect(provenance[PATH_]).toMatchObject({ state: "suggested", warning: text });
    });
    it("accept then re-run: the accepted value keeps the warning through a better run", () => {
      const chip = mergeProposals(
        form(),
        { [PATH_]: warnOnly() },
        [proposal(PATH_, "municipal", 0.5)],
        OPTS,
      ).provenance;
      // what accepting the chip stores: the chip as "prefilled" without its prior
      const { prior: _prior, ...rest } = chip[PATH_];
      const accepted = { [PATH_]: { ...rest, state: "prefilled" as const } };
      const again = mergeProposals(
        withValue("municipal"),
        accepted,
        [proposal(PATH_, "municipal", 1)],
        {
          runId: "run-2",
          now: NOW,
        },
      );
      expect(again.provenance[PATH_]).toMatchObject({ state: "prefilled", warning: text });
    });
    it("a stale NON-tech warning is still dropped when the new run no longer raises it", () => {
      const stale: ProvenanceEntry = {
        ...entry({ source: "permit", value: "municipal", confidence: 0.85 }),
        warning: "Check the listing",
      };
      const { provenance } = mergeProposals(
        withValue("municipal"),
        { [PATH_]: stale },
        [proposal(PATH_, "municipal", 0.85)],
        OPTS,
      );
      expect(provenance[PATH_].warning).toBeUndefined();
    });
  });

  describe("(b) a low-confidence first run, then the chip is dismissed", () => {
    it("the warning-only entry is parked as prior, so a dismiss can restore it", () => {
      const { fills, provenance } = mergeProposals(
        form(),
        { [PATH_]: warnOnly() },
        [proposal(PATH_, "municipal", 0.5)],
        OPTS,
      );
      expect(fills).toEqual([]);
      expect(provenance[PATH_]).toMatchObject({ state: "suggested", warning: text });
      expect(provenance[PATH_].prior).toEqual(warnOnly());
    });
    it("a second low-confidence run does not nest the parked entry", () => {
      const first = mergeProposals(
        form(),
        { [PATH_]: warnOnly() },
        [proposal(PATH_, "municipal", 0.5)],
        OPTS,
      );
      const again = mergeProposals(form(), first.provenance, [proposal(PATH_, "municipal", 0.55)], {
        runId: "run-2",
        now: NOW,
      });
      expect(again.provenance[PATH_].prior).toEqual(warnOnly());
      expect(again.provenance[PATH_].prior).not.toHaveProperty("prior");
    });
    it("a chip over no warning at all parks nothing", () => {
      const { provenance } = mergeProposals(form(), {}, [proposal(PATH_, "municipal", 0.5)], OPTS);
      expect(provenance[PATH_].prior).toBeUndefined();
    });
  });
});
