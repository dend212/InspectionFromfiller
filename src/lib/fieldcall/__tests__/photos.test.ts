import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isInspectionStoragePath } from "@/lib/inspection-media-path";
import { ADEQ_KEYS } from "../contract";
import type { PhotoTarget } from "../map-job";
import {
  checkPhotoUrl,
  copyFieldcallPhotos,
  fcpPhotoPath,
  fetchPhotoBytes,
  normalizePhoto,
  PHOTO_MAX_BYTES,
  type PhotoCopyDeps,
  photoCaption,
} from "../photos";
import { FIXTURE_MEDIA_ORIGIN, ITEM_IDS, MEDIA_INLET, MEDIA_OUTLET, okPhoto } from "./fixtures";

const INSPECTION = "0b9f1c52-7a8e-4a55-9a43-1d2f3e4a5b6c";
const NOW = new Date("2026-12-11T17:00:00.000Z");
const IN = ADEQ_KEYS.inletBaffle;
const OUT = ADEQ_KEYS.outletBaffle;

let jpegExif: Buffer;
let png3000: Buffer;
let webpSmall: Buffer;
let avif: Buffer;
let tiff: Buffer;
let gif: Buffer;
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');

beforeAll(async () => {
  const raw = (w: number, h: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: { r: 200, g: 50, b: 50 } } });
  jpegExif = await raw(40, 20)
    .jpeg()
    .withMetadata({
      orientation: 6,
      exif: {
        IFD0: { Copyright: "secret" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "33/1 30/1 0/1" },
      },
    })
    .toBuffer();
  png3000 = await raw(3000, 1000).png().toBuffer();
  webpSmall = await raw(100, 50).webp().toBuffer();
  avif = await raw(20, 20).heif({ compression: "av1" }).toBuffer();
  tiff = await raw(20, 20).tiff().toBuffer();
  gif = await raw(20, 20).gif().toBuffer();
});

const target = (
  key: PhotoTarget["key"],
  mediaId: string,
  over: Partial<PhotoTarget["photo"]> = {},
): PhotoTarget => ({
  key,
  itemId: ITEM_IDS[key],
  photo: okPhoto(mediaId, { expiresAt: new Date(NOW.getTime() + 600_000).toISOString(), ...over }),
  valueLabel: "Present, working",
});
const ARGS = (targets: PhotoTarget[]) => ({
  inspectionId: INSPECTION,
  jobNumber: "J260176",
  inspectionDate: "2026-12-11",
  techShortNames: "Mike R.",
  targets,
});

const img = (
  body: BodyInit | Buffer,
  type = "image/jpeg",
  status = 200,
  extra: Record<string, string> = {},
) => new Response(body as BodyInit, { status, headers: { "content-type": type, ...extra } });

interface Harness {
  deps: PhotoCopyDeps;
  fetchMock: ReturnType<typeof vi.fn>;
  uploads: Array<{ path: string; bytes: Buffer; opts: unknown }>;
  removes: string[][];
  rows: Array<Record<string, unknown>>;
  logs: string[];
  existing: Set<string>;
  refetch: ReturnType<typeof vi.fn>;
}
function harness(
  over: Partial<PhotoCopyDeps> = {},
  fetchImpl?: (url: string) => Promise<Response>,
): Harness {
  const h = {
    uploads: [] as Harness["uploads"],
    removes: [] as string[][],
    rows: [] as Harness["rows"],
    logs: [] as string[],
    existing: new Set<string>(),
  };
  const fetchMock = vi.fn(fetchImpl ?? (async () => img(jpegExif)));
  const refetch = vi.fn(
    async (_key: PhotoTarget["key"]) => null as ReturnType<typeof okPhoto> | null,
  );
  const deps: PhotoCopyDeps = {
    fetchImpl: fetchMock as unknown as typeof fetch,
    mediaOrigin: FIXTURE_MEDIA_ORIGIN,
    now: () => NOW,
    storage: {
      upload: async (path, bytes, opts) => {
        h.uploads.push({ path, bytes, opts });
        return { error: null };
      },
      remove: async (paths) => {
        h.removes.push(paths);
      },
    },
    insertRow: async (row) => {
      h.rows.push(row as unknown as Record<string, unknown>);
      return "inserted";
    },
    rowExists: async () => false,
    existingRefs: async () => h.existing,
    refetchPhoto: refetch,
    log: (l) => h.logs.push(l),
    ...over,
  };
  return { deps, fetchMock, refetch, ...h };
}

describe("checkPhotoUrl", () => {
  const ok = `${FIXTURE_MEDIA_ORIGIN}/storage/v1/object/sign/media/a/b.jpg?token=x`;
  it("accepts a signed media URL on the exact origin", () => {
    expect(checkPhotoUrl(ok, FIXTURE_MEDIA_ORIGIN)).toBe(true);
  });
  it.each([
    ["another origin", "https://other.example.test/storage/v1/object/sign/media/a/b.jpg?token=x"],
    ["http", "http://media.example.test/storage/v1/object/sign/media/a/b.jpg"],
    [
      "a look-alike host",
      "https://media.example.test.evil.com/storage/v1/object/sign/media/a/b.jpg",
    ],
    ["a prefix host", "https://evilmedia.example.test/storage/v1/object/sign/media/a/b.jpg"],
    ["a different port", "https://media.example.test:8443/storage/v1/object/sign/media/a/b.jpg"],
    ["the public path", "https://media.example.test/storage/v1/object/public/media/a/b.jpg"],
    ["another bucket", "https://media.example.test/storage/v1/object/sign/other/a/b.jpg"],
    [
      "a traversal out of the prefix",
      "https://media.example.test/storage/v1/object/sign/media/../x",
    ],
    ["an encoded traversal", "https://media.example.test/storage/v1/object/sign/media/%2e%2e/x"],
    ["an encoded slash", "https://media.example.test/storage/v1/object/sign/media/a%2fb"],
    ["a backslash", "https://media.example.test/storage/v1/object/sign/media/a\\b"],
    ["userinfo", "https://u:p@media.example.test/storage/v1/object/sign/media/a/b.jpg"],
    [
      "userinfo trick",
      "https://media.example.test@evil.example/storage/v1/object/sign/media/a/b.jpg",
    ],
    ["a non-URL", "not a url"],
    ["a data URL", "data:image/jpeg;base64,AAAA"],
    ["empty", ""],
  ])("rejects %s", (_n, url) => {
    expect(checkPhotoUrl(url, FIXTURE_MEDIA_ORIGIN)).toBe(false);
  });
});

describe("paths and captions", () => {
  it("fcpPhotoPath is inside the inspection folder and passes the media path check", () => {
    const p = fcpPhotoPath(INSPECTION, IN, MEDIA_INLET);
    expect(p).toBe(`${INSPECTION}/septic-tank/fcp-inlet_baffle-${MEDIA_INLET}.jpg`);
    expect(isInspectionStoragePath(INSPECTION, p)).toBe(true);
    expect(fcpPhotoPath(INSPECTION, OUT, MEDIA_OUTLET)).toContain("fcp-outlet_baffle-");
  });
  it("fcpPhotoPath refuses a non-uuid id", () => {
    expect(() => fcpPhotoPath("../x", IN, MEDIA_INLET)).toThrow();
    expect(() => fcpPhotoPath(INSPECTION, IN, "../../reports/x")).toThrow();
  });
  it("photoCaption", () => {
    expect(
      photoCaption(IN, "Present, damaged or not working", "J260176", "Mike R.", "2026-12-11"),
    ).toBe("Inlet baffle: Present, damaged or not working (FieldCall J260176, Mike R., Dec 11)");
    expect(photoCaption(OUT, null, null, "", null)).toBe("Outlet baffle: no answer (FieldCall)");
    expect(photoCaption(OUT, "x".repeat(900), "J1", "", null).length).toBeLessThanOrEqual(300);
  });
});

describe("copyFieldcallPhotos", () => {
  it("2. a bad URL fails with bad_url and never calls fetch", async () => {
    const h = harness();
    const t = target(IN, MEDIA_INLET, {
      url: "https://evil.example/storage/v1/object/sign/media/x.jpg",
    });
    const [r] = await copyFieldcallPhotos(ARGS([t]), h.deps);
    expect(r).toMatchObject({ status: "failed", reason: "bad_url" });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it("sends no credential and refuses redirects", async () => {
    const h = harness();
    await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    const [, init] = h.fetchMock.mock.calls[0];
    expect(init.redirect).toBe("error");
    expect(init.method).toBe("GET");
    expect(init.cache).toBe("no-store");
    expect(init.headers).toBeUndefined();
    expect(init.credentials).toBeUndefined();
  });

  it("3. a JPEG with orientation 6 and EXIF/GPS is stored as a rotated JPEG with no metadata", async () => {
    expect((await sharp(jpegExif).metadata()).exif).toBeDefined(); // the fixture really carries EXIF
    const h = harness();
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("copied");
    const stored = await sharp(h.uploads[0].bytes).metadata();
    expect(h.uploads[0].opts).toEqual({ contentType: "image/jpeg", upsert: false });
    expect(stored.format).toBe("jpeg");
    expect([stored.width, stored.height]).toEqual([20, 40]);
    expect(stored.exif).toBeUndefined();
    expect(stored.orientation).toBeUndefined();
    expect(h.uploads[0].bytes.includes(Buffer.from("secret"))).toBe(false);
    expect(h.rows[0]).toMatchObject({
      inspectionId: INSPECTION,
      type: "photo",
      storagePath: `${INSPECTION}/septic-tank/fcp-inlet_baffle-${MEDIA_INLET}.jpg`,
      label: "septic-tank",
      sortOrder: 0,
      sourceRef: `fcp-item:${ITEM_IDS[IN]}`,
      description: "Inlet baffle: Present, working (FieldCall J260176, Mike R., Dec 11)",
    });
  });

  it("4. a 3000x1000 PNG is stored as 2000x667 JPEG; a small WebP is not enlarged", async () => {
    const big = harness({}, async () => img(png3000, "image/png"));
    await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), big.deps);
    const m = await sharp(big.uploads[0].bytes).metadata();
    expect([m.format, m.width, m.height]).toEqual(["jpeg", 2000, 667]);
    const small = harness({}, async () => img(webpSmall, "image/webp"));
    await copyFieldcallPhotos(ARGS([target(OUT, MEDIA_OUTLET)]), small.deps);
    const s = await sharp(small.uploads[0].bytes).metadata();
    expect([s.format, s.width, s.height]).toEqual(["jpeg", 100, 50]);
    expect(small.rows[0]).toMatchObject({ sortOrder: 1 });
  });

  it("5. AVIF bytes under an image/jpeg header, and an image/heic header, are heic_unsupported", async () => {
    const a = harness({}, async () => img(avif, "image/jpeg"));
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), a.deps))[0]).toMatchObject({
      status: "failed",
      reason: "heic_unsupported",
    });
    const b = harness({}, async () => img(jpegExif, "image/heic"));
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), b.deps))[0].reason).toBe(
      "heic_unsupported",
    );
    expect(a.uploads).toHaveLength(0);
    expect(b.uploads).toHaveLength(0);
  });

  it("6. SVG, TIFF and GIF bytes served as image/jpeg, and text/html, are unsupported_format", async () => {
    for (const bytes of [svg, tiff, gif]) {
      const h = harness({}, async () => img(bytes, "image/jpeg"));
      expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps))[0].reason).toBe(
        "unsupported_format",
      );
      expect(h.uploads).toHaveLength(0);
    }
    const html = harness({}, async () => img("<html>", "text/html"));
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), html.deps))[0].reason).toBe(
      "unsupported_format",
    );
    const none = harness({}, async () => new Response(jpegExif as unknown as BodyInit));
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), none.deps))[0].reason).toBe(
      "unsupported_format",
    );
  });

  it("7. a truncated JPEG is undecodable", async () => {
    const h = harness({}, async () => img(jpegExif.subarray(0, 100)));
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r).toMatchObject({ status: "failed", reason: "undecodable" });
    expect(h.uploads).toHaveLength(0);
    expect(h.rows).toHaveLength(0);
  });

  it("8a. a declared Content-Length of 30 MB is too_large; the body is cancelled, never read", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const h = harness({}, async () =>
      img(body, "image/jpeg", 200, { "content-length": String(30 * 1024 * 1024) }),
    );
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps))[0].reason).toBe(
      "too_large",
    );
    expect(cancelled).toBe(true);
    expect(h.uploads).toHaveLength(0);
  });

  it("8b. 26 MB streamed with no Content-Length is too_large and the reader is cancelled", async () => {
    let cancelled = false;
    let chunks = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        chunks += 1;
        c.enqueue(new Uint8Array(1024 * 1024));
        if (chunks > 200) c.close(); // would run to 200 MB if the cap did not stop it
      },
      cancel() {
        cancelled = true;
      },
    });
    const h = harness({}, async () => img(body));
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps))[0].reason).toBe(
      "too_large",
    );
    expect(cancelled).toBe(true);
    expect(chunks).toBeLessThanOrEqual(30);
    expect(h.uploads).toHaveLength(0);
  });

  it("the cap is exactly PHOTO_MAX_BYTES (25 MB)", () => {
    expect(PHOTO_MAX_BYTES).toBe(25 * 1024 * 1024);
  });

  it("9a. 403 then (after one refetch) 200 is copied; refetch is called once", async () => {
    const calls: string[] = [];
    const fresh = okPhoto(MEDIA_INLET, {
      url: `${FIXTURE_MEDIA_ORIGIN}/storage/v1/object/sign/media/t/j/${MEDIA_INLET}.jpg?token=FRESH`,
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
    });
    const h = harness({}, async (url) => {
      calls.push(url);
      return url.includes("FRESH") ? img(jpegExif) : img("", "text/plain", 403);
    });
    h.refetch.mockResolvedValue(fresh);
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("copied");
    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
  });

  it("9b. 403 twice is expired; 400 and 401 behave the same; 500 is fetch_failed with no refetch", async () => {
    for (const status of [400, 401, 403]) {
      const h = harness({}, async () => img("", "text/plain", status));
      h.refetch.mockResolvedValue(
        okPhoto(MEDIA_INLET, { expiresAt: new Date(NOW.getTime() + 600_000).toISOString() }),
      );
      const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
      expect(r).toMatchObject({ status: "failed", reason: "expired" });
      expect(h.refetch).toHaveBeenCalledTimes(1);
      expect(h.fetchMock).toHaveBeenCalledTimes(2);
    }
    const h5 = harness({}, async () => img("", "text/plain", 500));
    const [r5] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h5.deps);
    expect(r5).toMatchObject({ status: "failed", reason: "fetch_failed" });
    expect(h5.refetch).not.toHaveBeenCalled();
  });

  it("a refetch that returns nothing, or a different media row, is expired and nothing is fetched twice", async () => {
    const h = harness({}, async () => img("", "text/plain", 403));
    h.refetch.mockResolvedValue(null);
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps))[0].reason).toBe(
      "expired",
    );
    const other = harness({}, async () => img("", "text/plain", 403));
    other.refetch.mockResolvedValue(
      okPhoto(MEDIA_OUTLET, { expiresAt: new Date(NOW.getTime() + 600_000).toISOString() }),
    );
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), other.deps))[0].reason).toBe(
      "expired",
    );
    expect(other.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a refetched URL that fails the origin check is bad_url and is not fetched", async () => {
    const h = harness({}, async () => img("", "text/plain", 403));
    h.refetch.mockResolvedValue(
      okPhoto(MEDIA_INLET, {
        url: "https://evil.example/storage/v1/object/sign/media/x.jpg",
        expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
      }),
    );
    expect((await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps))[0].reason).toBe(
      "bad_url",
    );
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("timeouts", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    it("9c. a hung fetch is fetch_failed at 20 s", async () => {
      const h = harness({}, (_url) => new Promise<Response>(() => {}));
      h.fetchMock.mockImplementation(
        (_u: string, init: RequestInit) =>
          new Promise((_res, rej) => {
            init.signal?.addEventListener("abort", () => rej(new DOMException("x", "AbortError")));
          }),
      );
      const p = copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
      await vi.advanceTimersByTimeAsync(19_999);
      let settled = false;
      p.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect((await p)[0]).toMatchObject({ status: "failed", reason: "fetch_failed" });
    });
    it("a body that stalls mid-stream is also cut at 20 s", async () => {
      const body = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) });
      const ctrl: { signal?: AbortSignal } = {};
      const h = harness({}, async () => img(body));
      h.fetchMock.mockImplementation(async (_u: string, init: RequestInit) => {
        ctrl.signal = init.signal as AbortSignal;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              init.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
            },
          }),
          { status: 200, headers: { "content-type": "image/jpeg" } },
        );
      });
      const p = copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
      await vi.advanceTimersByTimeAsync(20_001);
      expect((await p)[0]).toMatchObject({ status: "failed", reason: "fetch_failed" });
    });
  });

  it("10. an expiry less than 30 s away refetches before the first fetch", async () => {
    const fresh = okPhoto(MEDIA_INLET, {
      url: `${FIXTURE_MEDIA_ORIGIN}/storage/v1/object/sign/media/t/j/${MEDIA_INLET}.jpg?token=FRESH`,
      expiresAt: new Date(NOW.getTime() + 600_000).toISOString(),
    });
    const h = harness();
    h.refetch.mockResolvedValue(fresh);
    const t = target(IN, MEDIA_INLET, {
      expiresAt: new Date(NOW.getTime() + 10_000).toISOString(),
    });
    const [r] = await copyFieldcallPhotos(ARGS([t]), h.deps);
    expect(r.status).toBe("copied");
    expect(h.refetch).toHaveBeenCalledTimes(1);
    expect(h.fetchMock.mock.calls[0][0]).toContain("FRESH");
  });

  it("11. an upload that says 'already exists' is overwritten with our own bytes, then gets its row", async () => {
    const calls: Array<{ upsert: boolean; bytes: Buffer }> = [];
    const h = harness({
      storage: {
        upload: async (_path, bytes, opts) => {
          calls.push({ upsert: opts.upsert, bytes });
          return opts.upsert
            ? { error: null }
            : { error: { message: "The resource already exists", statusCode: "409" } };
        },
        remove: async (p) => {
          h.removes.push(p);
        },
      },
    });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("copied");
    expect(h.rows).toHaveLength(1);
    expect(calls.map((c) => c.upsert)).toEqual([false, true]);
    expect(calls[1].bytes.equals(calls[0].bytes)).toBe(true);
  });

  it("11b. a pre-planted file at the deterministic path is replaced by the re-encoded bytes, never registered as is", async () => {
    const planted = Buffer.from("<script>alert(1)</script>");
    const store = new Map<string, Buffer>([
      [`${INSPECTION}/septic-tank/fcp-inlet_baffle-${MEDIA_INLET}.jpg`, planted],
    ]);
    const h = harness({
      storage: {
        upload: async (path, bytes, opts) => {
          if (store.has(path) && !opts.upsert) {
            return { error: { message: "The resource already exists", statusCode: "409" } };
          }
          store.set(path, bytes);
          return { error: null };
        },
        remove: async () => undefined,
      },
    });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("copied");
    const stored = store.get(h.rows[0].storagePath as string) as Buffer;
    expect(stored.equals(planted)).toBe(false);
    expect((await sharp(stored).metadata()).format).toBe("jpeg");
  });

  it("11c. when the overwrite itself fails, nothing is registered", async () => {
    const h = harness({
      storage: {
        upload: async (_p, _b, opts) =>
          opts.upsert
            ? { error: { message: "denied", statusCode: "403" } }
            : { error: { message: "The resource already exists", statusCode: "409" } },
        remove: async () => undefined,
      },
    });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r).toMatchObject({ status: "failed", reason: "store_failed" });
    expect(h.rows).toHaveLength(0);
  });

  it("an upload error that is not 'already exists' is store_failed, no row", async () => {
    const h = harness({
      storage: {
        upload: async () => ({ error: { message: "bucket not found" } }),
        remove: async () => undefined,
      },
    });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r).toMatchObject({ status: "failed", reason: "store_failed" });
    expect(h.rows).toHaveLength(0);
  });

  it("12. insertRow 'exists' (a concurrent import won) is already and the object is not removed", async () => {
    const h = harness({ insertRow: async () => "exists" });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("already");
    expect(h.removes).toEqual([]);
  });

  it("13a. insertRow throwing after a fresh upload removes exactly that object", async () => {
    const h = harness({
      insertRow: async () => {
        throw new Error("db down");
      },
    });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r).toMatchObject({ status: "failed", reason: "store_failed" });
    expect(h.removes).toEqual([[`${INSPECTION}/septic-tank/fcp-inlet_baffle-${MEDIA_INLET}.jpg`]]);
  });

  it("13a-2. insertRow throwing but another call's row already points to the object: the object stays", async () => {
    const h = harness({
      insertRow: async () => {
        throw new Error("db down");
      },
      rowExists: async () => true,
    });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("failed");
    expect(h.removes).toEqual([]);
  });

  it("13a-3. the existence check itself failing also leaves the object alone", async () => {
    const h = harness({
      insertRow: async () => {
        throw new Error("db down");
      },
      rowExists: async () => {
        throw new Error("db still down");
      },
    });
    await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(h.removes).toEqual([]);
  });

  it("13a-4. the existence check is asked for this inspection and this source_ref", async () => {
    const asked: Array<[string, string]> = [];
    const h = harness({
      insertRow: async () => {
        throw new Error("db down");
      },
      rowExists: async (inspectionId, sourceRef) => {
        asked.push([inspectionId, sourceRef]);
        return false;
      },
    });
    await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(asked).toEqual([[INSPECTION, `fcp-item:${ITEM_IDS[IN]}`]]);
  });

  it("13b. insertRow throwing after an 'already exists' upload does not remove anything", async () => {
    const h = harness({
      storage: {
        upload: async (_p, _b, opts) =>
          opts.upsert ? { error: null } : { error: { message: "Duplicate", statusCode: "409" } },
        remove: async (p) => {
          h.removes.push(p);
        },
      },
      insertRow: async () => {
        throw new Error("db down");
      },
    });
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("failed");
    expect(h.removes).toEqual([]);
  });

  it("14. a source_ref that already exists is already, with no fetch", async () => {
    const h = harness();
    h.existing.add(`fcp-item:${ITEM_IDS[IN]}`);
    const [r] = await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), h.deps);
    expect(r.status).toBe("already");
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it("15. the same media on both baffles gives two paths, two rows, two source refs", async () => {
    const h = harness();
    await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET), target(OUT, MEDIA_INLET)]), h.deps);
    expect(h.uploads.map((u) => u.path)).toEqual(
      expect.arrayContaining([
        `${INSPECTION}/septic-tank/fcp-inlet_baffle-${MEDIA_INLET}.jpg`,
        `${INSPECTION}/septic-tank/fcp-outlet_baffle-${MEDIA_INLET}.jpg`,
      ]),
    );
    expect(new Set(h.rows.map((r) => r.sourceRef)).size).toBe(2);
  });

  it("16. both targets start fetching before either finishes", async () => {
    let started = 0;
    let startedWhenFirstFinished = -1;
    const release: Array<() => void> = [];
    const h = harness({}, async () => {
      started += 1;
      await new Promise<void>((r) => release.push(r));
      if (startedWhenFirstFinished < 0) startedWhenFirstFinished = started;
      return img(jpegExif);
    });
    const p = copyFieldcallPhotos(
      ARGS([target(IN, MEDIA_INLET), target(OUT, MEDIA_OUTLET)]),
      h.deps,
    );
    await vi.waitFor(() => expect(started).toBe(2));
    for (const r of release) r();
    const results = await p;
    expect(startedWhenFirstFinished).toBe(2);
    expect(results.map((r) => r.status)).toEqual(["copied", "copied"]);
  });

  it("17. no log line holds a URL, a token, a storage path or a host", async () => {
    const consoleLines: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
        consoleLines.push(a.map(String).join(" "));
      });
    }
    const failing = harness({}, async () => img("", "text/plain", 500));
    const okH = harness();
    const bad = harness();
    await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET)]), failing.deps);
    await copyFieldcallPhotos(ARGS([target(IN, MEDIA_INLET), target(OUT, MEDIA_OUTLET)]), okH.deps);
    await copyFieldcallPhotos(
      ARGS([
        target(IN, MEDIA_INLET, {
          url: "https://evil.example/storage/v1/object/sign/media/x?token=SECRET",
        }),
      ]),
      bad.deps,
    );
    const lines = [...failing.logs, ...okH.logs, ...bad.logs, ...consoleLines];
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(
        /^\[fieldcall-import\] photo job=J260176 key=(inlet|outlet)_baffle result=(copied|already|failed) reason=[a-z_-]+$/,
      );
      for (const bad of [
        "token=",
        "https://",
        "storage/v1",
        "septic-tank",
        "SECRET",
        "example.test",
        MEDIA_INLET,
      ]) {
        expect(line).not.toContain(bad);
      }
    }
    vi.restoreAllMocks();
  });
});

describe("fetchPhotoBytes and normalizePhoto", () => {
  it("returns the bytes of a good response", async () => {
    const buf = await fetchPhotoBytes("https://x.test/a", (async () =>
      img(jpegExif)) as unknown as typeof fetch);
    expect(buf.equals(jpegExif)).toBe(true);
  });
  it("normalizePhoto output is a JPEG and drops metadata", async () => {
    const out = await normalizePhoto(jpegExif);
    const m = await sharp(out).metadata();
    expect([m.format, m.exif]).toEqual(["jpeg", undefined]);
  });
  it("a huge-pixel image is refused as undecodable (50 MP cap)", async () => {
    const huge = await sharp({
      create: { width: 8000, height: 7000, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    await expect(normalizePhoto(huge)).rejects.toMatchObject({ reason: "undecodable" });
  }, 30_000);
});
