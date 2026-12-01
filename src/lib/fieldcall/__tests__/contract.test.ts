import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ADEQ_CONTRACT_PATH,
  ADEQ_CONTRACT_SHA256,
  ADEQ_KEYS,
  FCP_BAFFLE_VALUES,
  FCP_CONDITION_VALUES,
  FCP_SIZE,
  FCP_WATER_VALUES,
} from "../contract";
import { FIELD_KEY_RE, isFieldKey, isUuid } from "../ids";

interface ContractItem {
  key: string;
  inputType: string;
  requiresPhoto: boolean;
  options?: string[];
  photoOptionalFor?: string[];
  number?: Record<string, unknown>;
}
const bytes = readFileSync(path.join(process.cwd(), ADEQ_CONTRACT_PATH));
const contract = JSON.parse(bytes.toString("utf8")) as {
  contract: string;
  version: number;
  reportForm: string;
  items: ContractItem[];
};
const item = (key: string) => contract.items.find((i) => i.key === key)!;

describe("pinned FieldCall contract", () => {
  it("file hash equals ADEQ_CONTRACT_SHA256", () => {
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(ADEQ_CONTRACT_SHA256);
  });

  it("is version 1, reportForm adeq_gws432, 11 items", () => {
    expect(contract.contract).toBe("adeq-onsite");
    expect(contract.version).toBe(1);
    expect(contract.reportForm).toBe("adeq_gws432");
    expect(contract.items).toHaveLength(11);
  });

  it("item keys equal ADEQ_KEYS, in contract order", () => {
    expect(contract.items.map((i) => i.key)).toEqual(Object.values(ADEQ_KEYS));
  });

  it("every key matches FIELD_KEY_RE and is at most 64 chars", () => {
    for (const i of contract.items) {
      expect(i.key.length).toBeLessThanOrEqual(64);
      expect(FIELD_KEY_RE.test(i.key)).toBe(true);
    }
  });

  it("baffle, condition and water options equal the FCP_* value lists", () => {
    expect(item(ADEQ_KEYS.inletBaffle).options).toEqual([...FCP_BAFFLE_VALUES]);
    expect(item(ADEQ_KEYS.outletBaffle).options).toEqual([...FCP_BAFFLE_VALUES]);
    expect(item(ADEQ_KEYS.tankCondition).options).toEqual([...FCP_CONDITION_VALUES]);
    expect(item(ADEQ_KEYS.drainfieldCondition).options).toEqual([...FCP_CONDITION_VALUES]);
    expect(item(ADEQ_KEYS.waterSource).options).toEqual([...FCP_WATER_VALUES]);
  });

  it("both baffles require a photo, optional only for not_determined", () => {
    for (const k of [ADEQ_KEYS.inletBaffle, ADEQ_KEYS.outletBaffle]) {
      expect(item(k).requiresPhoto).toBe(true);
      expect(item(k).photoOptionalFor).toEqual(["not_determined"]);
    }
  });

  it("size item: number, gal, 200-10000, integer, allowNotDetermined", () => {
    const size = item(ADEQ_KEYS.sizeGallons);
    expect(size.inputType).toBe("number");
    expect(size.number).toEqual({
      unit: "gal",
      min: FCP_SIZE.min,
      max: FCP_SIZE.max,
      integer: true,
      allowNotDetermined: true,
    });
    expect(FCP_SIZE.notDetermined).toBe("not_determined");
  });

  it("yes_no and text items are the five expected keys", () => {
    const of = (t: string) =>
      contract.items
        .filter((i) => i.inputType === t)
        .map((i) => i.key)
        .sort();
    expect(of("yes_no")).toEqual(
      [ADEQ_KEYS.effluentFilter, ADEQ_KEYS.pumped, ADEQ_KEYS.flowTestDone].sort(),
    );
    expect(of("text")).toEqual([ADEQ_KEYS.flowTestNotes, ADEQ_KEYS.notableConcerns].sort());
  });
});

describe("id helpers", () => {
  it("isUuid accepts a v4 and a non-v4 hex id", () => {
    expect(isUuid("3f2b8c1e-5d4a-4b6f-9a1c-0e7d2f8b6a31")).toBe(true);
    expect(isUuid("00000000-0000-0000-0000-000000000001")).toBe(true);
  });
  it("isUuid rejects bad shapes", () => {
    expect(isUuid("insp-1")).toBe(false);
    expect(isUuid("{3F2B8C1E-5D4A-4B6F-9A1C-0E7D2F8B6A31}")).toBe(false);
    expect(isUuid("3f2b8c1e-5d4a-4b6f-9a1c-0e7d2f8b6a3")).toBe(false);
    expect(isUuid(42)).toBe(false);
  });
  it("isFieldKey accepts and rejects", () => {
    expect(isFieldKey("adeq.tank.pumped")).toBe(true);
    expect(isFieldKey("adeq")).toBe(false);
    expect(isFieldKey("Adeq.x")).toBe(false);
    expect(isFieldKey("a.b.c.d.e")).toBe(false);
    expect(isFieldKey(`a.${"b".repeat(63)}`)).toBe(false);
  });
});
