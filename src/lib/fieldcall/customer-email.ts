import type { FieldProvenance, ProvenanceEntry } from "@/lib/prefill/types";

/**
 * Where the customer email on an inspection came from. The email is a column (not a form field),
 * so its provenance sits under this one key of `field_provenance`. Nothing in the form reads it:
 * only the email dialog does. Browser-safe.
 */
export const CUSTOMER_EMAIL_PROVENANCE_KEY = "customerEmail";
export const CUSTOMER_EMAIL_RECORD_ID = "fcp-customer-email";

const norm = (value: string | null | undefined): string => (value ?? "").trim().toLowerCase();

/** The entry the import writes next to a customer email it took from FieldCall */
export function customerEmailEntry(email: string, now: string): ProvenanceEntry {
  return {
    source: "fieldcall",
    state: "prefilled",
    kind: "fill",
    value: email,
    confidence: 1,
    explanation: "Customer email from the FieldCall job",
    recordId: CUSTOMER_EMAIL_RECORD_ID,
    at: now,
  };
}

/** True only while the stored email is still the one FieldCall gave and nobody has changed it */
export function emailCameFromFieldcall(
  provenance: FieldProvenance | null | undefined,
  customerEmail: string | null | undefined,
): boolean {
  const entry = provenance?.[CUSTOMER_EMAIL_PROVENANCE_KEY];
  if (!entry || !customerEmail) return false;
  return (
    entry.source === "fieldcall" &&
    entry.state !== "edited" &&
    typeof entry.value === "string" &&
    norm(entry.value) === norm(customerEmail)
  );
}

/**
 * The provenance to store when `recipient` is saved as the customer email: unchanged when it is the
 * FieldCall address, the FieldCall entry marked edited when someone typed another one (the entry
 * stays so a stale browser tab saving the old map is still accepted).
 */
export function afterEmailSaved(
  provenance: FieldProvenance | null | undefined,
  recipient: string,
  now: string,
): FieldProvenance | null {
  const entry = provenance?.[CUSTOMER_EMAIL_PROVENANCE_KEY];
  if (!provenance || !entry || entry.source !== "fieldcall" || entry.state === "edited")
    return null;
  if (typeof entry.value === "string" && norm(entry.value) === norm(recipient)) return null;
  return {
    ...provenance,
    [CUSTOMER_EMAIL_PROVENANCE_KEY]: { ...entry, state: "edited", at: now },
  };
}
