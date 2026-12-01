/**
 * Text and address helpers shared by the Workiz and FieldCall imports. Pure; never logs.
 * (Moved out of src/lib/workiz/custom-fields.ts, which re-exports them under the old names.)
 */

export type SkipReason = "empty" | "ambiguous" | "unknown_option" | "out_of_range" | "invalid_apn";

export type MapResult<T extends string = string> =
  | { ok: true; value: T }
  | { ok: false; reason: SkipReason };

export const skip = (reason: SkipReason): { ok: false; reason: SkipReason } => ({
  ok: false,
  reason,
});

export const FREE_TEXT_MAX_CHARS = 4000;

/** First `max` code points; never cuts through a surrogate pair */
export function clipCodePoints(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
}
const NONE_ANSWER = /^(none|n\/?a|no concerns?)\.?$/i;

/** Tech notes: whitespace trimmed, internal newlines kept, capped at 4,000 chars */
export function mapFreeText(raw: string, opts: { dropNoneAnswers?: boolean } = {}): MapResult {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!text) return skip("empty");
  if (opts.dropNoneAnswers && NONE_ANSWER.test(text)) return skip("empty");
  return { ok: true, value: clipCodePoints(text, FREE_TEXT_MAX_CHARS) };
}

const collapse = (value: string): string => value.replace(/\s+/g, " ").trim();

/** "100 E Example Rd" + "12" → "100 E Example Rd #12" */
export function formatStreet(address: string, unit: string): string {
  const street = collapse(address);
  const unitText = collapse(unit).replace(/^#\s*/, "");
  if (!street) return "";
  return unitText ? `${street} #${unitText}` : street;
}

/** Title-cases only an all-lower or all-upper value ("laveen" → "Laveen"); mixed case is kept */
export function formatCity(city: string): string {
  const text = collapse(city);
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) return text;
  return text.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** `^\d{5}(-\d{4})?$` → first five digits; anything else → null (no fill, no chip) */
export function formatZip(zip: string): string | null {
  const text = zip.trim();
  return /^\d{5}(-\d{4})?$/.test(text) ? text.slice(0, 5) : null;
}

/** FieldCall line2 → the bare unit: "#5", "Unit 5", "Apt. 5", "Suite 5" → "5"; "" when empty */
export function unitOf(line2: string | null | undefined): string {
  return collapse(line2 ?? "").replace(/^(#|unit|apt\.?|apartment|ste\.?|suite)\s*/i, "");
}
