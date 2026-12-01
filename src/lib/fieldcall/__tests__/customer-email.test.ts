import { describe, expect, it } from "vitest";
import {
  afterEmailSaved,
  CUSTOMER_EMAIL_PROVENANCE_KEY as KEY,
  customerEmailEntry,
  emailCameFromFieldcall,
} from "../customer-email";

const NOW = "2026-12-01T10:00:00.000Z";
const prov = (email = "pat@example.test") => ({ [KEY]: customerEmailEntry(email, NOW) });

describe("customerEmailEntry", () => {
  it("is a FieldCall fill, prefilled, with the address as its value and no link", () => {
    expect(customerEmailEntry("pat@example.test", NOW)).toMatchObject({
      source: "fieldcall",
      state: "prefilled",
      kind: "fill",
      value: "pat@example.test",
      at: NOW,
    });
    expect(customerEmailEntry("a@b.test", NOW).sourceUrl).toBeUndefined();
  });
});

describe("emailCameFromFieldcall", () => {
  it("is true while the stored email is the FieldCall one (case and spaces ignored)", () => {
    expect(emailCameFromFieldcall(prov("Pat@Example.test"), " pat@example.TEST ")).toBe(true);
  });
  it("is false with no entry, no map, or no email", () => {
    expect(emailCameFromFieldcall({}, "pat@example.test")).toBe(false);
    expect(emailCameFromFieldcall(null, "pat@example.test")).toBe(false);
    expect(emailCameFromFieldcall(undefined, "pat@example.test")).toBe(false);
    expect(emailCameFromFieldcall(prov(), null)).toBe(false);
    expect(emailCameFromFieldcall(prov(), "")).toBe(false);
  });
  it("is false when the stored email is another address (typed later)", () => {
    expect(emailCameFromFieldcall(prov(), "someone.else@example.test")).toBe(false);
  });
  it("is false once the entry is marked edited, and for other sources", () => {
    const edited = {
      [KEY]: { ...customerEmailEntry("pat@example.test", NOW), state: "edited" as const },
    };
    expect(emailCameFromFieldcall(edited, "pat@example.test")).toBe(false);
    const workiz = {
      [KEY]: { ...customerEmailEntry("pat@example.test", NOW), source: "workiz" as const },
    };
    expect(emailCameFromFieldcall(workiz, "pat@example.test")).toBe(false);
  });
});

describe("afterEmailSaved", () => {
  it("changes nothing when the FieldCall address is saved again", () => {
    expect(afterEmailSaved(prov(), "PAT@example.test", NOW)).toBeNull();
  });
  it("marks the entry edited (and keeps it) when another address is saved", () => {
    const next = afterEmailSaved(prov(), "new@example.test", "2026-12-02T00:00:00.000Z");
    expect(next?.[KEY]).toMatchObject({
      source: "fieldcall",
      state: "edited",
      recordId: "fcp-customer-email",
      kind: "fill",
      at: "2026-12-02T00:00:00.000Z",
    });
    expect(emailCameFromFieldcall(next, "new@example.test")).toBe(false);
    expect(emailCameFromFieldcall(next, "pat@example.test")).toBe(false);
  });
  it("leaves other entries alone and does nothing without an entry or when already edited", () => {
    const other = {
      "facilityInfo.waterSource": { ...customerEmailEntry("x@y.test", NOW), explanation: "o" },
    };
    expect(afterEmailSaved(other, "a@b.test", NOW)).toBeNull();
    expect(afterEmailSaved(null, "a@b.test", NOW)).toBeNull();
    const withBoth = { ...other, ...prov() };
    expect(afterEmailSaved(withBoth, "a@b.test", NOW)).toMatchObject({
      "facilityInfo.waterSource": other["facilityInfo.waterSource"],
    });
    const once = afterEmailSaved(prov(), "a@b.test", NOW);
    expect(afterEmailSaved(once, "c@d.test", NOW)).toBeNull();
  });
});
