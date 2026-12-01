import type { PrefillSource, ProvenanceEntry } from "./types";

export interface SourceMeta {
  label: string;
  /** Tailwind classes for the badge dot */
  dotClass: string;
  /** Tailwind classes for chips/borders */
  accentClass: string;
}

export const SOURCE_META: Record<PrefillSource, SourceMeta> = {
  assessor: { label: "County Assessor", dotClass: "bg-blue-500", accentClass: "border-blue-300 text-blue-800 bg-blue-50" },
  permit: { label: "Permit records", dotClass: "bg-amber-500", accentClass: "border-amber-300 text-amber-900 bg-amber-50" },
  listing: { label: "Listing", dotClass: "bg-violet-500", accentClass: "border-violet-300 text-violet-900 bg-violet-50" },
  scan: { label: "Scanned form", dotClass: "bg-green-600", accentClass: "border-green-300 text-green-900 bg-green-50" },
  workiz: { label: "Workiz (legacy)", dotClass: "bg-pink-500", accentClass: "border-pink-300 text-pink-900 bg-pink-50" },
  fieldcall: { label: "FieldCall", dotClass: "bg-teal-600", accentClass: "border-teal-300 text-teal-900 bg-teal-50" },
};

export const EDITED_DOT_CLASS = "bg-gray-400";
export const VERIFIED_DOT_CLASS = "bg-emerald-600";

export const ONSITE_RECORD_PREFIX = "fcp-item:";
export const onsiteRecordId = (itemId: string): string => `${ONSITE_RECORD_PREFIX}${itemId}`;

/**
 * An on-site FieldCall answer: the tech's own observation. Protected like a user edit (merge.ts:
 * a later prefill run may only suggest a different value) and badged "On site". Header facts
 * (address, ZIP, ...) carry no recordId and are deliberately not covered.
 */
export const isOnsiteEntry = (
  e?: Pick<ProvenanceEntry, "source" | "kind" | "recordId"> | null,
): boolean =>
  !!e &&
  e.source === "fieldcall" &&
  e.kind === "fill" &&
  !!e.recordId?.startsWith(ONSITE_RECORD_PREFIX);

/** The on-site warning texts the FieldCall import writes start with this ("Tech couldn't tell the water source on site") */
export const TECH_WARNING_PREFIX = "Tech couldn't";

/** A warning-only entry from the tech's on-site answers (they could not tell) */
export const isOnsiteWarningEntry = (
  e?: Pick<ProvenanceEntry, "source" | "kind" | "explanation"> | null,
): boolean =>
  !!e && e.source === "fieldcall" && e.kind === "warning" && e.explanation.startsWith(TECH_WARNING_PREFIX);

/** A `warning` line that is the tech's own "could not tell on site" text, carried onto a later fill */
export const isTechWarningText = (w?: string | null): boolean => !!w && w.startsWith(TECH_WARNING_PREFIX);
