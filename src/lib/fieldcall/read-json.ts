import type { NextResponse } from "next/server";
import type { FieldcallErrorBody } from "@/types/fieldcall-import";
import { errorResponse } from "./route-errors";

/** The FieldCall routes take a few short fields; 10 KB is far above any real request */
export const MAX_JSON_BODY_BYTES = 10 * 1024;

export const NOT_JSON_TEXT = "That request wasn't sent as JSON. Reload the page and try again.";
export const TOO_BIG_TEXT = "That request is too big. Reload the page and try again.";

const isJsonType = (contentType: string | null): boolean => {
  const mime = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return mime === "application/json" || (mime.startsWith("application/") && mime.endsWith("+json"));
};

const declaredLength = (request: Request): number | null => {
  const raw = request.headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  return Number(raw.trim());
};

/** True when the request says it carries a body (a length above 0, chunked transfer, or a body stream) */
const claimsBody = (request: Request): boolean => {
  const length = declaredLength(request);
  if (length !== null) return length > 0;
  return request.headers.has("transfer-encoding") || request.body !== null;
};

type Refusal = NextResponse<FieldcallErrorBody>;

/**
 * Header-only check, for routes that read no body: a body that is not JSON (415) or is over the
 * cap (413) is refused; a request without a body passes.
 */
export function checkBodyHeaders(request: Request): Refusal | null {
  const length = declaredLength(request);
  if (length !== null && length > MAX_JSON_BODY_BYTES) {
    return errorResponse(413, "payload_too_large", TOO_BIG_TEXT);
  }
  if (claimsBody(request) && !isJsonType(request.headers.get("content-type"))) {
    return errorResponse(415, "unsupported_media_type", NOT_JSON_TEXT);
  }
  return null;
}

/**
 * Reads a JSON body only after the content type (415) and the size (413) are checked, and reads
 * at most the cap even when the length header is missing or false. An unreadable body gives
 * `null`, which the caller's schema turns into its usual 400.
 */
export async function readJsonBody(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Refusal }> {
  if (!isJsonType(request.headers.get("content-type"))) {
    return { ok: false, response: errorResponse(415, "unsupported_media_type", NOT_JSON_TEXT) };
  }
  const length = declaredLength(request);
  if (length !== null && length > MAX_JSON_BODY_BYTES) {
    return { ok: false, response: errorResponse(413, "payload_too_large", TOO_BIG_TEXT) };
  }
  if (!request.body) return { ok: true, value: null };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_JSON_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, response: errorResponse(413, "payload_too_large", TOO_BIG_TEXT) };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: true, value: null };
  }
  try {
    const text = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: true, value: null };
  }
}
