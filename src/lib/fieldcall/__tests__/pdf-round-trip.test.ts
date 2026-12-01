import { describe, expect, it } from "vitest";
import { mapFormDataToFields } from "@/lib/pdf/field-mapping";
import { CONDITION_SUMMARY, HYDRAULIC_LOAD, PUMPING, TANK_COUNT } from "@/lib/pdf/pdf-field-names";
import { ADEQ_KEYS, type AdeqKey } from "../contract";
import { mapFieldcallJob } from "../map-job";
import type { FcpAnswer, FcpPayload } from "../schema";
import { assertImportTokens } from "../token-guard";
import { answered, fullPayload } from "./fixtures";

/**
 * Spec 4.6 item 4: every contract value, mapped and guarded, must light the right box on the real
 * PDF field mapping. Nothing here changes production code.
 */
const NOW = "2026-12-12T09:00:00.000Z";
const K = ADEQ_KEYS;

function pdf(key: AdeqKey, value: string, mutate?: (p: FcpPayload) => void) {
  const payload = structuredClone(fullPayload());
  payload.onSite.answers[key] = answered(key, value, "label") as FcpAnswer;
  mutate?.(payload);
  const plan = assertImportTokens(
    mapFieldcallJob(
      { kind: "full", payload, jobUrl: null },
      { inspectorName: "Daniel Endres", importerRole: "admin", now: NOW },
    ),
    NOW,
  );
  expect(plan.issues.filter((i) => i.kind === "token_rejected")).toEqual([]);
  return mapFormDataToFields(plan.formData);
}

const onlyTrue = (boxes: Record<string, boolean>, names: string[]): string[] =>
  names.filter((n) => boxes[n]);

describe("tank size → capacity fields", () => {
  it("1000 ticks Estimate only, and prints the size", () => {
    const m = pdf(K.sizeGallons, "1000");
    expect(m.textFields.tankCapacity).toBe("1000");
    expect(
      onlyTrue(m.checkboxFields, [
        "capacityBasisMeasurement",
        "capacityBasisVolumePumped",
        "capacityBasisEstimate",
        "capacityBasisPermit",
        "capacityBasisNotDetermined",
      ]),
    ).toEqual(["capacityBasisEstimate"]);
  });
  it("not_determined ticks Not determined, prints the reason, leaves the size blank", () => {
    const m = pdf(K.sizeGallons, "not_determined");
    expect(m.checkboxFields.capacityBasisNotDetermined).toBe(true);
    expect(m.checkboxFields.capacityBasisEstimate).toBe(false);
    expect(m.textFields.capacityNotDeterminedReason).toBe("Could not be determined on site");
    expect(m.textFields.tankCapacity).toBe("");
  });
});

describe("baffles", () => {
  const names = (side: "inlet" | "outlet") => ({
    present: `${side}BafflePresent`,
    operational: `${side}BaffleOperational`,
    notOperational: `${side}BaffleNotOperational`,
    notPresent: `${side}BaffleNotPresent`,
    notDetermined: `${side}BaffleNotDetermined`,
  });
  const expected = {
    present_operational: ["present", "operational"],
    present_not_operational: ["present", "notOperational"],
    not_present: ["notPresent"],
    not_determined: ["notDetermined"],
  } as const;
  for (const [side, key] of [
    ["inlet", K.inletBaffle],
    ["outlet", K.outletBaffle],
  ] as const) {
    for (const [value, boxes] of Object.entries(expected)) {
      it(`${side} ${value}`, () => {
        const n = names(side);
        const m = pdf(key, value);
        const lit = onlyTrue(m.checkboxFields, Object.values(n));
        expect(lit.sort()).toEqual(boxes.map((b) => n[b]).sort());
      });
    }
  }
});

describe("yes / no", () => {
  it.each([
    ["yes", "effluentFilterPresent", "effluentFilterNotPresent"],
    ["no", "effluentFilterNotPresent", "effluentFilterPresent"],
  ])("effluent filter %s", (v, on, off) => {
    const m = pdf(K.effluentFilter, v);
    expect(m.checkboxFields[on]).toBe(true);
    expect(m.checkboxFields[off]).toBe(false);
  });
  it.each([
    ["yes", PUMPING.tanksPumpedOptions.yes],
    ["no", PUMPING.tanksPumpedOptions.no],
  ])("pumped %s", (v, choice) => {
    expect(pdf(K.pumped, v).radioFields[PUMPING.tanksPumped]).toBe(choice);
  });
  it.each([
    ["yes", HYDRAULIC_LOAD.testOptions.yes],
    ["no", HYDRAULIC_LOAD.testOptions.no],
  ])("flow test %s", (v, choice) => {
    expect(pdf(K.flowTestDone, v).radioFields[HYDRAULIC_LOAD.test]).toBe(choice);
  });
});

describe("conditions", () => {
  const cases = [
    ["operational", "operational"],
    ["operational_with_concerns", "concerns"],
    ["not_operational", "notOperational"],
  ] as const;
  it.each(cases)("tank %s", (v, option) => {
    expect(pdf(K.tankCondition, v).radioFields[CONDITION_SUMMARY.septicTank]).toBe(
      CONDITION_SUMMARY.septicTankOptions[option],
    );
  });
  it.each(cases)("drainfield %s", (v, option) => {
    expect(pdf(K.drainfieldCondition, v).radioFields[CONDITION_SUMMARY.disposalWorks]).toBe(
      CONDITION_SUMMARY.disposalWorksOptions[option],
    );
  });
  it("not_determined ticks nothing for either condition", () => {
    const m = pdf(K.tankCondition, "not_determined", (p) => {
      p.onSite.answers[K.drainfieldCondition] = answered(
        K.drainfieldCondition,
        "not_determined",
        "x",
      );
    });
    expect(CONDITION_SUMMARY.septicTank in m.radioFields).toBe(false);
    expect(CONDITION_SUMMARY.disposalWorks in m.radioFields).toBe(false);
  });
});

describe("water source", () => {
  const boxes = [
    "waterSourceMunicipal",
    "waterSourcePrivateCompany",
    "waterSourcePrivateWell",
    "waterSourceSharedWell",
    "waterSourceHauled",
  ];
  it.each([
    ["municipal", "waterSourceMunicipal"],
    ["private_company", "waterSourcePrivateCompany"],
    ["private_well", "waterSourcePrivateWell"],
    ["shared_well", "waterSourceSharedWell"],
    ["hauled_water", "waterSourceHauled"],
  ])("%s ticks exactly one box", (v, box) => {
    expect(onlyTrue(pdf(K.waterSource, v).checkboxFields, boxes)).toEqual([box]);
  });
  it("not_determined ticks none", () => {
    expect(onlyTrue(pdf(K.waterSource, "not_determined").checkboxFields, boxes)).toEqual([]);
  });
});

describe("comments and tank count", () => {
  it("short comments print as typed", () => {
    const m = pdf(K.flowTestNotes, "Ran 150 gal.");
    expect(m.textFields.disposalWorksComments).toBe("Ran 150 gal.");
    expect(m.textFields.septicTankComments).toBe("Second lid cracked.");
    expect(m.overflow.hasOverflow).toBe(false);
  });
  it("long comments say See Comments and overflow the full text", () => {
    const long = `${"x".repeat(250)} end`;
    const m = pdf(K.notableConcerns, long);
    expect(m.textFields.septicTankComments).toBe("See Comments");
    expect(
      m.overflow.overflowSections.find((s) => s.fieldName === "septicTankComments")?.text,
    ).toBe(long);
    const m2 = pdf(K.flowTestNotes, long);
    expect(m2.textFields.disposalWorksComments).toBe("See Comments");
  });
  it("numberOfTanks stays blank, so no tank-count radio is ticked", () => {
    expect(TANK_COUNT.numberOfTanks in pdf(K.pumped, "yes").radioFields).toBe(false);
  });
});
