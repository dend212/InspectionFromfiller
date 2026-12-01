import type { FieldcallImportIssue, FieldcallPhotoReason } from "@/types/fieldcall-import";
import type { AdeqKey } from "./contract";

/**
 * Plain-English wording for the import banner. Pure and browser-safe: the keys below are
 * compared as strings, so this file does not import the contract at run time.
 */
export const ADEQ_KEY_LABELS: Record<AdeqKey, string> = {
  "adeq.tank.size_gallons": "Main tank size",
  "adeq.tank.inlet_baffle": "Inlet baffle",
  "adeq.tank.outlet_baffle": "Outlet baffle",
  "adeq.tank.effluent_filter_present": "Effluent filter",
  "adeq.tank.pumped": "Tank pumped",
  "adeq.drainfield.flow_test_done": "Flow test done",
  "adeq.drainfield.flow_test_notes": "Flow test notes",
  "adeq.overall.tank_condition": "Overall: septic tank",
  "adeq.overall.drainfield_condition": "Overall: drainfield",
  "adeq.overall.water_source": "Water source",
  "adeq.overall.notable_concerns": "Notable concerns",
};

export const PHOTO_REASON_TEXT: Record<FieldcallPhotoReason, string> = {
  rejected: "the photo isn't attached to this job in FieldCall",
  missing: "no photo in FieldCall",
  not_taken: "no photo in FieldCall",
  bad_url: "it came from an unexpected address and was not downloaded",
  expired: "it couldn't be downloaded",
  fetch_failed: "it couldn't be downloaded",
  too_large: "it is larger than 25 MB",
  heic_unsupported: "HEIC photos aren't supported, upload a JPEG by hand",
  unsupported_format: "it isn't a JPEG, PNG or WebP",
  undecodable: "the file is damaged",
  store_failed: "it couldn't be saved",
  same_photo_both_baffles: "the same photo was used for both baffles",
  gone: "it isn't available in FieldCall any more",
  still_copying: "the import stopped before it was copied, use Retry photos",
};

/** Photo problems a second try can fix */
export const RETRYABLE_PHOTO_REASONS: ReadonlySet<string> = new Set([
  "expired",
  "fetch_failed",
  "store_failed",
  "missing",
  "still_copying",
]);

const INVALID_REASON_TEXT: Record<string, string> = {
  out_of_range: "out of range",
  not_an_option: "not one of the choices",
  partial_number: "incomplete number",
};

const labelOf = (key: string | undefined, fallback: string): string =>
  key ? ((ADEQ_KEY_LABELS as Record<string, string>)[key] ?? key) : fallback;

/** One sentence per issue, for people who never saw the checklist. React text only. */
export function issueText(issue: FieldcallImportIssue): string {
  switch (issue.kind) {
    case "missing_answer":
      return `${labelOf(issue.key, "An item")}: not answered in FieldCall.`;
    case "invalid_answer": {
      const why = INVALID_REASON_TEXT[issue.reason ?? ""] ?? "not usable";
      return `${labelOf(issue.key, "An item")}: the FieldCall answer couldn't be used (${why}).`;
    }
    case "unknown_value":
      return `${labelOf(issue.key, "An item")}: this app doesn't recognise the FieldCall answer.`;
    case "unknown_key":
      return `FieldCall sent a checklist item this app doesn't know (${issue.key ?? "unnamed"}).`;
    case "token_rejected":
      return `A value for ${issue.key ?? "a field"} was blocked by the safety check and left blank.`;
    case "photo": {
      const why =
        (PHOTO_REASON_TEXT as Record<string, string>)[issue.reason ?? ""] ??
        "it couldn't be copied";
      return `${labelOf(issue.key, "A")} photo: ${why}`;
    }
    case "legacy_checklist":
      return "This job used the old FieldCall checklist. Only the address, date and techs were filled; the old answers are offered as a suggestion under Septic Tank comments.";
    case "no_checklist":
      return "This job had no checklist in FieldCall. Only the address, date and techs were filled.";
    case "override":
      return `Finished with an override in FieldCall. Left blank: ${issue.reason ?? "some required items"}.`;
    case "unsupported_contract":
      return "FieldCall uses a newer checklist version. Only the address, date and techs were filled.";
    case "non_az_state":
      return "FieldCall lists a state other than Arizona for this address.";
    case "job_number_cut":
      return "The FieldCall job number is longer than this app keeps (32 characters); the first 32 are saved.";
    case "customer_email_unusable":
      return "The customer's email in FieldCall could not be used.";
    default:
      return "Something from FieldCall couldn't be imported.";
  }
}

/** What the Retry photos button tells the person. Pure and browser-safe. */
export function retryResultText(result: {
  copied: number;
  already: number;
  failed: ReadonlyArray<{ key: string; reason: string }>;
}): { level: "success" | "warning" | "error"; text: string } {
  const photos = (n: number) => `${n} photo${n === 1 ? "" : "s"}`;
  if (result.failed.length === 0) {
    return {
      level: "success",
      text:
        result.copied > 0 ? `${photos(result.copied)} copied.` : "The photos are already copied.",
    };
  }
  const why = result.failed
    .map((f) => {
      const label = (ADEQ_KEY_LABELS as Record<string, string | undefined>)[f.key] ?? "A photo";
      const reason = (PHOTO_REASON_TEXT as Record<string, string | undefined>)[f.reason];
      return `${label}: ${reason ?? "it couldn't be copied"}`;
    })
    .join("; ");
  if (result.copied > 0) {
    return {
      level: "warning",
      text: `${photos(result.copied)} copied, ${result.failed.length} could not be copied: ${why}.`,
    };
  }
  return { level: "error", text: `${photos(result.failed.length)} could not be copied: ${why}.` };
}
