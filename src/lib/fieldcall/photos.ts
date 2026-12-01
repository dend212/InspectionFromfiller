import "server-only";
import sharp from "sharp";
import { onsiteRecordId } from "@/lib/prefill/sources";
import { createAdminClient } from "@/lib/supabase/admin";
import type { FieldcallPhotoReason } from "@/types/fieldcall-import";
import { getFieldcallConfig } from "./config";
import { ADEQ_KEYS } from "./contract";
import { FieldcallError } from "./errors";
import { isUuid } from "./ids";
import type { PhotoTarget } from "./map-job";
import {
  type FieldcallPhotoRow,
  insertFieldcallPhotoRow,
  listSourceRefs,
  sourceRefRowExists,
} from "./photo-store";
import type { FcpPhoto } from "./schema";

/**
 * Copies the two baffle photos from FieldCall storage into IFF storage and `inspection_media`.
 *
 * What may be fetched: only an https URL whose origin is exactly FIELDCALL_MEDIA_ORIGIN and whose
 * normalised path is under /storage/v1/object/sign/media/ (checkPhotoUrl). No request carries a
 * credential. Redirects are refused. Size and type are enforced while streaming. The bytes are
 * never stored as received: they are decoded and re-encoded (EXIF and GPS dropped). Nothing from
 * a URL, a body or a path is ever logged.
 */

export const PHOTO_MAX_BYTES = 25 * 1024 * 1024;
export const PHOTO_FETCH_TIMEOUT_MS = 20_000;
export const PHOTO_EXPIRY_MARGIN_MS = 30_000;
export const PHOTO_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const SIGNED_MEDIA_PREFIX = "/storage/v1/object/sign/media/";
export const PHOTO_BUCKET = "inspection-media";
const PHOTO_MAX_EDGE = 2000;
const PHOTO_MAX_PIXELS = 50_000_000;
const CAPTION_MAX = 300;

export class PhotoError extends Error {
  readonly reason: FieldcallPhotoReason;
  constructor(reason: FieldcallPhotoReason) {
    super(`photo ${reason}`);
    this.name = "PhotoError";
    this.reason = reason;
  }
}

type PhotoKey = PhotoTarget["key"];
type OkPhoto = Extract<FcpPhoto, { status: "ok" }>;

const KEY_SLUG: Record<PhotoKey, "inlet_baffle" | "outlet_baffle"> = {
  [ADEQ_KEYS.inletBaffle]: "inlet_baffle",
  [ADEQ_KEYS.outletBaffle]: "outlet_baffle",
};
const KEY_TITLE: Record<PhotoKey, string> = {
  [ADEQ_KEYS.inletBaffle]: "Inlet baffle",
  [ADEQ_KEYS.outletBaffle]: "Outlet baffle",
};

/**
 * https, no userinfo, origin exactly `mediaOrigin`, and a path that, after the URL parser has
 * resolved dot segments, still starts with the signed-media prefix. Encoded slashes, backslashes
 * and encoded dots are refused outright so the path cannot be read differently by the server.
 */
export function checkPhotoUrl(url: string, mediaOrigin: string): boolean {
  // The URL parser turns "\\" into "/" for https, so check the raw text too
  if (url.includes("\\")) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "") return false;
  if (u.origin !== mediaOrigin) return false;
  if (!u.pathname.startsWith(SIGNED_MEDIA_PREFIX)) return false;
  if (/%2e|%2f|%5c|\\/i.test(u.pathname)) return false;
  return true;
}

/** `${inspectionId}/septic-tank/fcp-<inlet_baffle|outlet_baffle>-${mediaId}.jpg`; both ids must be uuids */
export function fcpPhotoPath(inspectionId: string, key: PhotoKey, mediaId: string): string {
  if (!isUuid(inspectionId) || !isUuid(mediaId)) throw new Error("bad photo path input");
  return `${inspectionId}/septic-tank/fcp-${KEY_SLUG[key]}-${mediaId}.jpg`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Inlet baffle: Present, damaged or not working (FieldCall J260176, Mike R., Dec 11)" */
export function photoCaption(
  key: PhotoKey,
  valueLabel: string | null,
  jobNumber: string | null,
  techShortNames: string,
  inspectionDate: string | null,
): string {
  const dateMatch = inspectionDate ? /^\d{4}-(\d{2})-(\d{2})$/.exec(inspectionDate) : null;
  const date = dateMatch
    ? `${MONTHS[Number(dateMatch[1]) - 1] ?? ""} ${Number(dateMatch[2])}`.trim()
    : "";
  const source = [`FieldCall${jobNumber ? ` ${jobNumber}` : ""}`, techShortNames, date]
    .filter(Boolean)
    .join(", ");
  const label = valueLabel?.trim() ? valueLabel.trim() : "no answer";
  return `${KEY_TITLE[key]}: ${label} (${source})`.slice(0, CAPTION_MAX);
}

function combineSignals(
  outer: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const abort = (reason: unknown): void => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  const onOuter = (): void => abort(outer?.reason);
  if (outer?.aborted) abort(outer.reason);
  else outer?.addEventListener("abort", onOuter, { once: true });
  // setTimeout (not AbortSignal.timeout) so fake timers drive it in tests
  const timer = setTimeout(() => abort(new DOMException("Timed out", "TimeoutError")), timeoutMs);
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuter);
    },
  };
}

/**
 * One GET with redirect "error" and a 20 s limit over request AND body. The Content-Type and the
 * 25 MB cap are enforced before and while reading; the reader is cancelled the moment the cap is
 * passed. 400/401/403 (an expired or refused signature) are reported as `expired`.
 */
export async function fetchPhotoBytes(
  url: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Buffer> {
  const guard = combineSignals(signal, PHOTO_FETCH_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        signal: guard.signal,
      });
    } catch {
      throw new PhotoError("fetch_failed"); // network error, refused redirect, timeout
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      throw new PhotoError("expired");
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      throw new PhotoError("fetch_failed");
    }

    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > PHOTO_MAX_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new PhotoError("too_large");
    }
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type === "image/heic" || type === "image/heif") {
      await res.body?.cancel().catch(() => {});
      throw new PhotoError("heic_unsupported");
    }
    if (!(PHOTO_CONTENT_TYPES as readonly string[]).includes(type)) {
      await res.body?.cancel().catch(() => {});
      throw new PhotoError("unsupported_format");
    }
    if (!res.body) throw new PhotoError("fetch_failed");

    reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > PHOTO_MAX_BYTES) {
          await reader.cancel().catch(() => {});
          throw new PhotoError("too_large");
        }
        chunks.push(value);
      }
    } catch (err) {
      if (err instanceof PhotoError) throw err;
      throw new PhotoError("fetch_failed"); // body error or the timeout fired mid-stream
    }
    return Buffer.concat(chunks, total);
  } finally {
    guard.dispose();
    // Never leave a half-read body open
    await reader?.cancel().catch(() => {});
  }
}

/** Format allowlist on what the bytes really are, then a clean re-encode (no metadata kept) */
export async function normalizePhoto(bytes: Buffer): Promise<Buffer> {
  let format: string | undefined;
  try {
    format = (await sharp(bytes, { limitInputPixels: PHOTO_MAX_PIXELS }).metadata()).format;
  } catch {
    throw new PhotoError("undecodable");
  }
  if (format === "heif") throw new PhotoError("heic_unsupported");
  if (format !== "jpeg" && format !== "png" && format !== "webp") {
    throw new PhotoError("unsupported_format");
  }
  try {
    return await sharp(bytes, { limitInputPixels: PHOTO_MAX_PIXELS, failOn: "error" })
      .rotate()
      .resize({
        width: PHOTO_MAX_EDGE,
        height: PHOTO_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw new PhotoError("undecodable");
  }
}

export interface PhotoCopyDeps {
  fetchImpl: typeof fetch;
  mediaOrigin: string;
  now: () => Date;
  storage: {
    upload(
      path: string,
      bytes: Buffer,
      opts: { contentType: "image/jpeg"; upsert: boolean },
    ): Promise<{ error: { message?: string; statusCode?: string } | null }>;
    remove(paths: string[]): Promise<unknown>;
  };
  insertRow(values: FieldcallPhotoRow): Promise<"inserted" | "exists">;
  /** Whether a row with this (inspection, source_ref) exists: the guard before an uploaded object is removed */
  rowExists(inspectionId: string, sourceRef: string): Promise<boolean>;
  /** source_ref values already on this inspection */
  existingRefs(inspectionId: string): Promise<Set<string>>;
  /** One fresh payload GET; null when the photo is no longer available */
  refetchPhoto(key: PhotoKey): Promise<OkPhoto | null>;
  log(line: string): void;
}

export interface PhotoCopyResult {
  key: PhotoKey;
  status: "copied" | "already" | "failed";
  reason?: FieldcallPhotoReason;
}

const ALREADY_EXISTS = /already exists|duplicate/i;

async function copyOne(
  target: PhotoTarget,
  args: {
    inspectionId: string;
    jobNumber: string | null;
    inspectionDate: string | null;
    techShortNames: string;
  },
  deps: PhotoCopyDeps,
  existing: Set<string>,
): Promise<PhotoCopyResult> {
  const { key } = target;
  const sourceRef = onsiteRecordId(target.itemId);
  if (existing.has(sourceRef)) return { key, status: "already" };

  let photo: OkPhoto = target.photo;
  let refetched = false;
  const refetch = async (): Promise<boolean> => {
    refetched = true;
    const fresh = await deps.refetchPhoto(key);
    // A fresh signature for a different media row is not the photo we were asked to copy
    if (!fresh || fresh.mediaId !== target.photo.mediaId) return false;
    photo = fresh;
    return true;
  };

  if (!checkPhotoUrl(photo.url, deps.mediaOrigin)) throw new PhotoError("bad_url");
  const expiresAt = Date.parse(photo.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt - deps.now().getTime() < PHOTO_EXPIRY_MARGIN_MS) {
    if (!(await refetch())) throw new PhotoError("expired");
    if (!checkPhotoUrl(photo.url, deps.mediaOrigin)) throw new PhotoError("bad_url");
  }

  let bytes: Buffer;
  try {
    bytes = await fetchPhotoBytes(photo.url, deps.fetchImpl);
  } catch (err) {
    if (!(err instanceof PhotoError) || err.reason !== "expired" || refetched) throw err;
    if (!(await refetch())) throw new PhotoError("expired");
    if (!checkPhotoUrl(photo.url, deps.mediaOrigin)) throw new PhotoError("bad_url");
    bytes = await fetchPhotoBytes(photo.url, deps.fetchImpl);
  }

  const jpeg = await normalizePhoto(bytes);
  const storagePath = fcpPhotoPath(args.inspectionId, key, target.photo.mediaId);

  let uploadedNow = false;
  const { error } = await deps.storage.upload(storagePath, jpeg, {
    contentType: "image/jpeg",
    upsert: false,
  });
  if (error) {
    if (!(error.statusCode === "409" || ALREADY_EXISTS.test(error.message ?? ""))) {
      throw new PhotoError("store_failed");
    }
    // Something is already at this deterministic path (a racing call, or a file planted there). Never
    // register what is there: replace it with the bytes we just fetched and re-encoded. It is not ours
    // to remove afterwards (a racing call's row may point at it), so uploadedNow stays false.
    const { error: overwriteError } = await deps.storage.upload(storagePath, jpeg, {
      contentType: "image/jpeg",
      upsert: true,
    });
    if (overwriteError) throw new PhotoError("store_failed");
  } else {
    uploadedNow = true;
  }

  let outcome: "inserted" | "exists";
  try {
    outcome = await deps.insertRow({
      inspectionId: args.inspectionId,
      type: "photo",
      storagePath,
      label: "septic-tank",
      description: photoCaption(
        key,
        target.valueLabel,
        args.jobNumber,
        args.techShortNames,
        args.inspectionDate,
      ),
      sortOrder: key === ADEQ_KEYS.inletBaffle ? 0 : 1,
      sourceRef,
    });
  } catch {
    // Only an object this call created may be removed, and only when no row points at it (a racing
    // call may have inserted its row for the same path). If the check fails, the object stays.
    if (uploadedNow) {
      const taken = await deps.rowExists(args.inspectionId, sourceRef).catch(() => true);
      if (!taken) await deps.storage.remove([storagePath]).catch(() => {});
    }
    throw new PhotoError("store_failed");
  }
  return { key, status: outcome === "inserted" ? "copied" : "already" };
}

export async function copyFieldcallPhotos(
  args: {
    inspectionId: string;
    jobNumber: string | null;
    inspectionDate: string | null;
    techShortNames: string;
    targets: PhotoTarget[];
  },
  deps: PhotoCopyDeps,
): Promise<PhotoCopyResult[]> {
  const existing = await deps.existingRefs(args.inspectionId);
  return Promise.all(
    args.targets.map(async (target): Promise<PhotoCopyResult> => {
      let result: PhotoCopyResult;
      try {
        result = await copyOne(target, args, deps, existing);
      } catch (err) {
        result = {
          key: target.key,
          status: "failed",
          reason: err instanceof PhotoError ? err.reason : "store_failed",
        };
      }
      deps.log(
        `[fieldcall-import] photo job=${args.jobNumber ?? "-"} key=${KEY_SLUG[target.key]} result=${result.status} reason=${result.reason ?? "-"}`,
      );
      return result;
    }),
  );
}

/** Production wiring: global fetch, the admin storage client, the DB, the configured media origin */
export function createPhotoCopyDeps(overrides: Partial<PhotoCopyDeps> = {}): PhotoCopyDeps {
  const mediaOrigin = overrides.mediaOrigin ?? getFieldcallConfig()?.mediaOrigin;
  if (!mediaOrigin) throw new FieldcallError("not_configured");
  return {
    fetchImpl: (input, init) => fetch(input, init),
    mediaOrigin,
    now: () => new Date(),
    storage: {
      upload: async (path, bytes, opts) => {
        const { error } = await createAdminClient()
          .storage.from(PHOTO_BUCKET)
          .upload(path, bytes, opts);
        return {
          error: error
            ? { message: error.message, statusCode: (error as { statusCode?: string }).statusCode }
            : null,
        };
      },
      remove: (paths) => createAdminClient().storage.from(PHOTO_BUCKET).remove(paths),
    },
    insertRow: async (values) => insertFieldcallPhotoRow((await import("@/lib/db")).db, values),
    rowExists: async (inspectionId, sourceRef) =>
      sourceRefRowExists((await import("@/lib/db")).db, inspectionId, sourceRef),
    existingRefs: async (inspectionId) =>
      listSourceRefs((await import("@/lib/db")).db, inspectionId),
    refetchPhoto: async () => null,
    log: (line) => console.info(line),
    ...overrides,
  };
}
