import { describe, expect, it } from "vitest";
import { fieldProvenanceSchema } from "@/lib/prefill/provenance-schema";
import {
  ADEQ_KEYS,
  type AdeqKey,
  FCP_BAFFLE_VALUES,
  FCP_CONDITION_VALUES,
  FCP_WATER_VALUES,
} from "../contract";
import { importFormSchema } from "../import-schema";
import { type FieldcallImportPlan, mapFieldcallJob } from "../map-job";
import type { FcpAnswer, FcpPayload } from "../schema";
import { assertImportSchemas, assertImportTokens, IMPORT_TOKEN_ALLOWLIST } from "../token-guard";
import { answered, fullPayload } from "./fixtures";

const NOW = "2026-12-12T09:00:00.000Z";
const K = ADEQ_KEYS;
const T0 = "septicTank.tanks.0";

const plan = (payload: FcpPayload = fullPayload()): FieldcallImportPlan =>
  mapFieldcallJob(
    { kind: "full", payload, jobUrl: "https://fcp.example.test/jobs/x" },
    { inspectorName: "Daniel Endres", importerRole: "admin", now: NOW },
  );
const withAnswer = (key: AdeqKey, a: FcpAnswer): FcpPayload => {
  const p = structuredClone(fullPayload());
  p.onSite.answers[key] = a;
  return p;
};
const rejected = (p: FieldcallImportPlan) =>
  p.issues.filter((i) => i.kind === "token_rejected").map((i) => i.key);

describe("assertImportTokens", () => {
  it("1. the full fixture passes untouched", () => {
    const p = plan();
    const out = assertImportTokens(p, NOW);
    expect(out).toEqual(p);
    expect(out).not.toBe(p);
  });

  it('2. a forged capacityBasis "measurement" is reset, its entry removed, token_rejected issued', () => {
    const p = plan();
    p.formData.septicTank.tanks[0].capacityBasis = "measurement";
    const out = assertImportTokens(p, NOW);
    expect(out.formData.septicTank.tanks[0].capacityBasis).toBe("");
    expect(out.fieldProvenance[`${T0}.capacityBasis`]).toBeUndefined();
    expect(out.writtenPaths).not.toContain(`${T0}.capacityBasis`);
    expect(rejected(out)).toEqual([`${T0}.capacityBasis`]);
    expect(out.issues[0]).toMatchObject({ kind: "token_rejected", at: NOW });
    // the rest is intact
    expect(out.formData.septicTank.tanks[0].tankCapacity).toBe("1000");
    // the input plan was not mutated
    expect(p.formData.septicTank.tanks[0].capacityBasis).toBe("measurement");
  });

  it("3. a baffle array with the legacy single token is rejected; the split tokens pass", () => {
    const p = plan();
    p.formData.septicTank.tanks[0].inletBaffleCondition = ["present_operational"];
    p.formData.septicTank.tanks[0].outletBaffleCondition = ["present", "present"];
    const out = assertImportTokens(p, NOW);
    expect(out.formData.septicTank.tanks[0].inletBaffleCondition).toEqual([]);
    expect(out.formData.septicTank.tanks[0].outletBaffleCondition).toEqual([]);
    expect(rejected(out)).toEqual([`${T0}.inletBaffleCondition`, `${T0}.outletBaffleCondition`]);
  });

  it("4. a water source label or a condition label is rejected", () => {
    const p = plan();
    p.formData.facilityInfo.waterSource = "city";
    p.formData.facilityInfo.septicTankCondition = "Operational";
    const out = assertImportTokens(p, NOW);
    expect(out.formData.facilityInfo.waterSource).toBe("");
    expect(out.formData.facilityInfo.septicTankCondition).toBe("");
    expect(rejected(out).sort()).toEqual([
      "facilityInfo.septicTankCondition",
      "facilityInfo.waterSource",
    ]);
  });

  it('5. tankCapacity "other" and "99999" are rejected, and the basis set with it goes too', () => {
    for (const bad of ["other", "99999", "199", "1e3"]) {
      const p = plan();
      p.formData.septicTank.tanks[0].tankCapacity = bad;
      const out = assertImportTokens(p, NOW);
      expect(out.formData.septicTank.tanks[0].tankCapacity).toBe("");
      expect(out.formData.septicTank.tanks[0].capacityBasis).toBe("");
      expect(out.fieldProvenance[`${T0}.tankCapacity`]).toBeUndefined();
      expect(rejected(out)).toContain(`${T0}.tankCapacity`);
    }
  });

  it("6. an unlisted written path is rejected (fail closed), and so is an unrecorded change", () => {
    const p = plan();
    p.formData.facilityInfo.facilityName = "Injected";
    p.writtenPaths.push("facilityInfo.facilityName");
    p.fieldProvenance["facilityInfo.facilityName"] = {
      source: "fieldcall",
      state: "prefilled",
      kind: "fill",
      value: "Injected",
      confidence: 1,
      explanation: "x",
      at: NOW,
    };
    p.formData.facilityInfo.sellerName = "Sneaky"; // changed but never recorded in writtenPaths
    const out = assertImportTokens(p, NOW);
    expect(out.formData.facilityInfo.facilityName).toBe("");
    expect(out.fieldProvenance["facilityInfo.facilityName"]).toBeUndefined();
    expect(out.formData.facilityInfo.sellerName).toBe("");
    expect(rejected(out)).toEqual(
      expect.arrayContaining(["facilityInfo.facilityName", "facilityInfo.sellerName"]),
    );
  });

  it("a rejected address column is cleared; a bad zip, parcel and date are rejected", () => {
    const p = plan();
    p.formData.facilityInfo.facilityZip = "85254-1234";
    p.formData.facilityInfo.taxParcelNumber = "bogus";
    p.formData.facilityInfo.dateOfInspection = "2026-02-31";
    p.formData.facilityInfo.facilityAddress = "x".repeat(201);
    const out = assertImportTokens(p, NOW);
    expect(out.columns.facilityZip).toBeNull();
    expect(out.columns.facilityAddress).toBeNull();
    expect(out.columns.facilityCity).toBe("Scottsdale");
    expect(rejected(out)).toEqual(
      expect.arrayContaining([
        "facilityInfo.facilityZip",
        "facilityInfo.taxParcelNumber",
        "facilityInfo.dateOfInspection",
        "facilityInfo.facilityAddress",
      ]),
    );
  });

  it("a forged secondary chip value is dropped", () => {
    const p = plan();
    p.fieldProvenance["secondary.facilityInfo.sellerName"].value = ["not", "a", "string"];
    const out = assertImportTokens(p, NOW);
    expect(out.fieldProvenance["secondary.facilityInfo.sellerName"]).toBeUndefined();
    expect(rejected(out)).toContain("secondary.facilityInfo.sellerName");
  });

  it("every allowlist key is one the mapper can write", () => {
    const written = new Set(plan().writtenPaths);
    for (const key of Object.keys(IMPORT_TOKEN_ALLOWLIST)) {
      // these two only appear for a "not determined" size and for a legacy checklist
      if (key === `${T0}.capacityNotDeterminedReason`) continue;
      if (key === "secondary.septicTank.septicTankComments") continue;
      expect(written.has(key), key).toBe(true);
    }
  });

  it("8. every contract option maps to an accepted token or a documented not-written outcome", () => {
    const cases: Array<[AdeqKey, readonly string[], string]> = [
      [K.inletBaffle, FCP_BAFFLE_VALUES, `${T0}.inletBaffleCondition`],
      [K.outletBaffle, FCP_BAFFLE_VALUES, `${T0}.outletBaffleCondition`],
      [K.tankCondition, FCP_CONDITION_VALUES, "facilityInfo.septicTankCondition"],
      [K.drainfieldCondition, FCP_CONDITION_VALUES, "facilityInfo.disposalWorksCondition"],
      [K.waterSource, FCP_WATER_VALUES, "facilityInfo.waterSource"],
      [K.effluentFilter, ["yes", "no"], `${T0}.effluentFilterPresent`],
      [K.pumped, ["yes", "no"], "septicTank.tanksPumped"],
      [K.flowTestDone, ["yes", "no"], "disposalWorks.hydraulicLoadTestPerformed"],
      [K.sizeGallons, ["200", "1000", "10000", "not_determined"], `${T0}.capacityBasis`],
    ];
    for (const [key, values, path] of cases) {
      for (const value of values) {
        const p = plan(withAnswer(key, answered(key, value, "label")));
        const out = assertImportTokens(p, NOW);
        expect(rejected(out), `${key}=${value}`).toEqual([]);
        // either written (and still there after the guard) or documented as not written
        const wasWritten = p.writtenPaths.includes(path);
        expect(out.writtenPaths.includes(path)).toBe(wasWritten);
        if (!wasWritten) {
          expect(["not_determined"]).toContain(value);
          expect(p.fieldProvenance[path]?.kind ?? "warning").toBe("warning");
        }
      }
    }
  });
});

describe("assertImportSchemas", () => {
  it("7. passes for the full fixture and for a blank facilityName", () => {
    const p = plan();
    expect(p.formData.facilityInfo.facilityName).toBe("");
    expect(() => assertImportSchemas(p)).not.toThrow();
    expect(importFormSchema.safeParse(p.formData).success).toBe(true);
    expect(fieldProvenanceSchema.safeParse(p.fieldProvenance).success).toBe(true);
  });

  it("passes for every variant the mapper can produce for the legacy and none checklists", () => {
    for (const checklist of ["legacy", "none"] as const) {
      const payload = structuredClone(fullPayload());
      payload.onSite.checklist = checklist;
      payload.onSite.answers = {};
      expect(() => assertImportSchemas(plan(payload))).not.toThrow();
    }
  });

  it('throws a bare Error("import_schema") for tanksPumped "maybe", with no details', () => {
    const p = plan();
    (p.formData.septicTank as { tanksPumped: string }).tanksPumped = "maybe";
    expect(() => assertImportSchemas(p)).toThrowError(new Error("import_schema"));
  });

  it("throws when the provenance map is invalid", () => {
    const p = plan();
    p.fieldProvenance["bad key!"] = p.fieldProvenance["facilityInfo.waterSource"];
    expect(() => assertImportSchemas(p)).toThrowError("import_schema");
  });
});
