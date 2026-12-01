import { describe, expect, it } from "vitest";
import type {
  FieldcallImportIssue,
  FieldcallIssueKind,
  FieldcallPhotoReason,
} from "@/types/fieldcall-import";
import { ADEQ_KEYS } from "../contract";
import {
  ADEQ_KEY_LABELS,
  issueText,
  PHOTO_REASON_TEXT,
  RETRYABLE_PHOTO_REASONS,
  retryResultText,
} from "../labels";

const at = "2026-12-01T10:00:00.000Z";
const KINDS: FieldcallIssueKind[] = [
  "missing_answer",
  "invalid_answer",
  "unknown_value",
  "unknown_key",
  "token_rejected",
  "photo",
  "legacy_checklist",
  "no_checklist",
  "override",
  "unsupported_contract",
  "non_az_state",
  "job_number_cut",
  "customer_email_unusable",
];
const REASONS = Object.keys(PHOTO_REASON_TEXT) as FieldcallPhotoReason[];
const RAW_TOKEN =
  /present_not_operational|present_operational|not_present|not_determined|operational_with_concerns|private_company|municipal|_/;

describe("labels", () => {
  it("has a label for every contract key", () => {
    for (const key of Object.values(ADEQ_KEYS)) expect(ADEQ_KEY_LABELS[key]).toBeTruthy();
  });
  it("has text for every photo reason, and retries only the fixable ones", () => {
    expect(REASONS).toHaveLength(14);
    for (const r of REASONS) expect(PHOTO_REASON_TEXT[r].length).toBeGreaterThan(5);
    expect([...RETRYABLE_PHOTO_REASONS].sort()).toEqual([
      "expired",
      "fetch_failed",
      "missing",
      "still_copying",
      "store_failed",
    ]);
    for (const r of RETRYABLE_PHOTO_REASONS) expect(REASONS).toContain(r);
  });
});

describe("issueText", () => {
  it.each(KINDS)("kind %s gives a sentence", (kind) => {
    const text = issueText({ kind, key: ADEQ_KEYS.outletBaffle, reason: "not_an_option", at });
    expect(text.length).toBeGreaterThan(10);
  });
  it("uses the exact wording", () => {
    const k = ADEQ_KEYS.sizeGallons;
    expect(issueText({ kind: "missing_answer", key: k, at })).toBe(
      "Main tank size: not answered in FieldCall.",
    );
    expect(issueText({ kind: "invalid_answer", key: k, reason: "out_of_range", at })).toBe(
      "Main tank size: the FieldCall answer couldn't be used (out of range).",
    );
    expect(issueText({ kind: "invalid_answer", key: k, reason: "not_an_option", at })).toContain(
      "(not one of the choices)",
    );
    expect(issueText({ kind: "invalid_answer", key: k, reason: "partial_number", at })).toContain(
      "(incomplete number)",
    );
    expect(issueText({ kind: "unknown_value", key: ADEQ_KEYS.waterSource, at })).toBe(
      "Water source: this app doesn't recognise the FieldCall answer.",
    );
    expect(issueText({ kind: "unknown_key", key: "adeq.x.y", at })).toBe(
      "FieldCall sent a checklist item this app doesn't know (adeq.x.y).",
    );
    expect(issueText({ kind: "token_rejected", key: "facilityInfo.waterSource", at })).toBe(
      "A value for facilityInfo.waterSource was blocked by the safety check and left blank.",
    );
    expect(
      issueText({ kind: "photo", key: ADEQ_KEYS.outletBaffle, reason: "heic_unsupported", at }),
    ).toBe("Outlet baffle photo: HEIC photos aren't supported, upload a JPEG by hand");
    expect(issueText({ kind: "override", reason: "Water source", at })).toBe(
      "Finished with an override in FieldCall. Left blank: Water source.",
    );
    expect(issueText({ kind: "non_az_state", key: "facilityInfo.facilityState", at })).toBe(
      "FieldCall lists a state other than Arizona for this address.",
    );
    expect(issueText({ kind: "no_checklist", at })).toBe(
      "This job had no checklist in FieldCall. Only the address, date and techs were filled.",
    );
    expect(issueText({ kind: "unsupported_contract", reason: "contract v2", at })).toBe(
      "FieldCall uses a newer checklist version. Only the address, date and techs were filled.",
    );
  });
  it("every photo reason produces its own text", () => {
    for (const reason of REASONS) {
      const text = issueText({ kind: "photo", key: ADEQ_KEYS.inletBaffle, reason, at });
      expect(text).toBe(`Inlet baffle photo: ${PHOTO_REASON_TEXT[reason]}`);
    }
  });
  it("no sentence shows a raw checklist token", () => {
    for (const kind of KINDS) {
      for (const key of Object.values(ADEQ_KEYS)) {
        const issue: FieldcallImportIssue = { kind, key, reason: "out_of_range", at };
        if (kind === "unknown_key" || kind === "token_rejected" || kind === "override") continue; // these show a key or FieldCall label on purpose
        expect(issueText(issue)).not.toMatch(RAW_TOKEN);
      }
    }
  });
  it("copes with missing key and unknown reasons", () => {
    expect(issueText({ kind: "missing_answer", at })).toBe("An item: not answered in FieldCall.");
    expect(issueText({ kind: "photo", reason: "who_knows", at })).toBe(
      "A photo: it couldn't be copied",
    );
    expect(issueText({ kind: "invalid_answer", key: ADEQ_KEYS.pumped, at })).toContain(
      "(not usable)",
    );
    expect(issueText({ kind: "override", at })).toContain("some required items");
  });
});

describe("retryResultText", () => {
  const IN = "adeq.tank.inlet_baffle";
  const OUT = "adeq.tank.outlet_baffle";
  it("only copied", () => {
    expect(retryResultText({ copied: 2, already: 0, failed: [] })).toEqual({
      level: "success",
      text: "2 photos copied.",
    });
    expect(retryResultText({ copied: 1, already: 1, failed: [] }).text).toBe("1 photo copied.");
  });
  it("copied and failed", () => {
    expect(
      retryResultText({ copied: 1, already: 0, failed: [{ key: OUT, reason: "rejected" }] }),
    ).toEqual({
      level: "warning",
      text: `1 photo copied, 1 could not be copied: Outlet baffle: ${PHOTO_REASON_TEXT.rejected}.`,
    });
  });
  it("only failed, two of them", () => {
    expect(
      retryResultText({
        copied: 0,
        already: 0,
        failed: [
          { key: IN, reason: "gone" },
          { key: OUT, reason: "missing" },
        ],
      }),
    ).toEqual({
      level: "error",
      text: `2 photos could not be copied: Inlet baffle: ${PHOTO_REASON_TEXT.gone}; Outlet baffle: ${PHOTO_REASON_TEXT.missing}.`,
    });
  });
  it("nothing to do", () => {
    expect(retryResultText({ copied: 0, already: 2, failed: [] })).toEqual({
      level: "success",
      text: "The photos are already copied.",
    });
  });
  it("gone reads plainly", () => {
    expect(PHOTO_REASON_TEXT.gone).toBe("it isn't available in FieldCall any more");
  });
});
