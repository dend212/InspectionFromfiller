import { describe, expect, it } from "vitest";
import type { FieldProvenance, ProvenanceEntry } from "@/lib/prefill/types";
import { checkFieldcallProvenance } from "../provenance-guard";

const ORIGIN = "https://fcp.example.test";
const ITEM = "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
const P = "septicTank.tanks.0.tankCapacity";

const onsite = (over: Partial<ProvenanceEntry> = {}): ProvenanceEntry => ({
  source: "fieldcall",
  state: "prefilled",
  kind: "fill",
  value: "1000",
  confidence: 1,
  explanation: "From the FieldCall on-site checklist (J260176)",
  recordId: ITEM,
  sourceUrl: `${ORIGIN}/jobs/abc`,
  at: "2026-12-11T10:00:00.000Z",
  ...over,
});
const permit = (over: Partial<ProvenanceEntry> = {}): ProvenanceEntry => ({
  source: "permit",
  state: "suggested",
  kind: "fill",
  value: "1500",
  confidence: 1,
  explanation: "Permit OW-17-00474 p.1",
  at: "2026-12-12T10:00:00.000Z",
  ...over,
});
const check = (
  stored: FieldProvenance,
  incoming: FieldProvenance,
  origin: string | null = ORIGIN,
) => checkFieldcallProvenance(stored, incoming, origin);

describe("checkFieldcallProvenance", () => {
  it("accepts an unchanged map and a map without any FieldCall entry", () => {
    expect(check({ [P]: onsite() }, { [P]: onsite() }).ok).toBe(true);
    expect(check({}, { x: permit() }).ok).toBe(true);
  });

  it("refuses a forged FieldCall entry on a path that has none stored", () => {
    const r = check({}, { [P]: onsite() });
    expect(r).toMatchObject({ ok: false, path: P });
    // an 'On site' look-alike on a path where only a non-FieldCall entry is stored
    expect(check({ [P]: permit() }, { [P]: onsite() }).ok).toBe(false);
  });

  it("refuses a FieldCall entry smuggled in as the prior of another entry", () => {
    const forged = { ...permit(), prior: onsite() };
    expect(check({ [P]: permit() }, { [P]: forged }).ok).toBe(false);
  });

  it("refuses a changed recordId, an added recordId and a removed recordId", () => {
    expect(check({ [P]: onsite() }, { [P]: onsite({ recordId: "fcp-item:other" }) }).ok).toBe(
      false,
    );
    const header = onsite({ recordId: undefined });
    expect(check({ [P]: header }, { [P]: onsite() }).ok).toBe(false);
    expect(check({ [P]: onsite() }, { [P]: header }).ok).toBe(false);
  });

  it("refuses a changed source or kind on a stored FieldCall entry's slot only through the same rules", () => {
    expect(check({ [P]: onsite() }, { [P]: onsite({ kind: "warning" }) }).ok).toBe(false);
  });

  it.each([
    ["another host", "https://evil.example.test/jobs/abc"],
    ["a look-alike host", "https://fcp.example.test.evil.com/x"],
    ["http", "http://fcp.example.test/x"],
    ["a local api path", "/api/inspections/x"],
    ["a different port", "https://fcp.example.test:8443/x"],
  ])("refuses a sourceUrl on %s", (_n, url) => {
    expect(check({ [P]: onsite() }, { [P]: onsite({ sourceUrl: url }) }).ok).toBe(false);
  });

  it("refuses any sourceUrl when FieldCall is not configured, accepts none", () => {
    expect(
      check(
        { [P]: onsite({ sourceUrl: undefined }) },
        { [P]: onsite({ sourceUrl: undefined }) },
        null,
      ).ok,
    ).toBe(true);
    expect(check({ [P]: onsite() }, { [P]: onsite() }, null).ok).toBe(false);
  });

  it("accepts the UI's own transitions", () => {
    const stored = { [P]: onsite() };
    // verify
    expect(
      check(stored, { [P]: onsite({ state: "verified", at: "2026-12-13T00:00:00.000Z" }) }).ok,
    ).toBe(true);
    // mark edited (value changed by the office)
    expect(check(stored, { [P]: onsite({ state: "edited", value: "1250" }) }).ok).toBe(true);
    // clear / remove
    expect(check(stored, {}).ok).toBe(true);
    // dismiss a warning line attached to it
    const warned = { [P]: onsite({ warning: "Check it" }) };
    expect(check(warned, { [P]: onsite() }).ok).toBe(true);
  });

  it("accepts a permit chip parking the on-site entry as prior, and restoring it on dismiss", () => {
    const parked = { ...permit(), prior: onsite() };
    expect(check({ [P]: onsite() }, { [P]: parked }).ok).toBe(true);
    expect(check({ [P]: parked }, { [P]: onsite() }).ok).toBe(true);
  });

  it("accepting a permit chip (the FieldCall prior dropped) is accepted", () => {
    const parked = { ...permit(), prior: onsite() };
    expect(check({ [P]: parked }, { [P]: permit({ state: "prefilled" }) }).ok).toBe(true);
  });

  it("leaves non-FieldCall sources alone, including URLs and new entries", () => {
    const a = permit({ sourceUrl: "https://elsewhere.example.test/x" });
    expect(check({}, { a: a, b: permit({ source: "workiz" }) }).ok).toBe(true);
  });

  it("a secondary FieldCall chip is only valid where one is stored", () => {
    const sec = "secondary.facilityInfo.sellerName";
    const chip = onsite({
      recordId: undefined,
      confidence: 0.6,
      state: "suggested",
      sourceUrl: undefined,
    });
    expect(check({ [sec]: chip }, { [sec]: chip }).ok).toBe(true);
    expect(check({}, { [sec]: chip }).ok).toBe(false);
  });
});
