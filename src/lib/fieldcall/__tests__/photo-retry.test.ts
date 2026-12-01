import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { ADEQ_KEYS } from "../contract";
import { FieldcallError } from "../errors";
import { photoTargetsOf, techShortNamesOf } from "../map-job";
import { type RetryDeps, retryFieldcallPhotos } from "../photo-retry";
import { FIXTURE_MEDIA_ORIGIN, fullPayload, MEDIA_INLET, MEDIA_OUTLET, okPhoto } from "./fixtures";

vi.mock("server-only", () => ({}));

const INSPECTION = {
  id: "0b9f1c52-7a8e-4a55-9a43-1d2f3e4a5b6c",
  fcpJobId: fullPayload().job.id,
  fcpJobNumber: "J260176",
};

const withPhotos = () => {
  const p = fullPayload();
  const a = p.onSite.answers;
  for (const [key, media] of [
    [ADEQ_KEYS.inletBaffle, MEDIA_INLET],
    [ADEQ_KEYS.outletBaffle, MEDIA_OUTLET],
  ] as const) {
    const ans = a[key];
    if (ans) ans.photo = okPhoto(media);
  }
  return { kind: "full" as const, payload: p, jobUrl: null };
};

describe("photoTargetsOf", () => {
  it("lists the ok baffle photos in order, and nothing for a header-only result", () => {
    expect(photoTargetsOf(withPhotos()).map((t) => t.key)).toEqual([
      ADEQ_KEYS.inletBaffle,
      ADEQ_KEYS.outletBaffle,
    ]);
    expect(
      photoTargetsOf({
        kind: "header_only",
        header: withPhotos().payload,
        contractVersion: 2,
        jobUrl: null,
      }),
    ).toEqual([]);
  });
});

describe("retryFieldcallPhotos", () => {
  const mk = async (over: Partial<RetryDeps> = {}, existing = new Set<string>()) => {
    const jpeg = await sharp({ create: { width: 20, height: 10, channels: 3, background: "#c33" } })
      .jpeg()
      .toBuffer();
    const insertRow = vi.fn(async (_v: unknown) => "inserted" as const);
    const upload = vi.fn(async () => ({ error: null }));
    const record = vi.fn(
      async (
        _id: string,
        _r: readonly unknown[],
        _now: string,
        _refs?: ReadonlyMap<string, string>,
      ) => {},
    );
    const getPayload = vi.fn(async () => withPhotos());
    const deps: RetryDeps = {
      getPayload,
      copyDeps: (refetchPhoto) => ({
        fetchImpl: (async () =>
          new Response(new Uint8Array(jpeg), {
            headers: { "content-type": "image/jpeg" },
          })) as typeof fetch,
        mediaOrigin: FIXTURE_MEDIA_ORIGIN,
        now: () => new Date(),
        storage: { upload, remove: vi.fn(async () => {}) },
        insertRow,
        rowExists: async () => false,
        existingRefs: async () => existing,
        refetchPhoto,
        log: () => {},
      }),
      recordIssues: record,
      now: () => new Date("2026-12-01T10:00:00Z"),
      ...over,
    };
    return { deps, insertRow, upload, record, getPayload };
  };

  it("copies both photos, records the results once, reports counts", async () => {
    const { deps, insertRow, record } = await mk();
    const out = await retryFieldcallPhotos(INSPECTION, deps);
    expect(out).toEqual({ copied: 2, already: 0, failed: [] });
    expect(insertRow).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][2]).toBe("2026-12-01T10:00:00.000Z");
    // the photo key -> source_ref map lets the store ignore a late failure for a photo that is saved
    expect([...(record.mock.calls[0][3] ?? [])].map(([, ref]) => ref)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^fcp-item:[0-9a-f-]{36}$/)]),
    );
    expect(record.mock.calls[0][3]?.size).toBe(2);
  });

  it("does not fetch or upload photos that already have a row", async () => {
    const refs = new Set(photoTargetsOf(withPhotos()).map((t) => `fcp-item:${t.itemId}`));
    const { deps, upload, insertRow } = await mk({}, refs);
    const out = await retryFieldcallPhotos(INSPECTION, deps);
    expect(out).toEqual({ copied: 0, already: 2, failed: [] });
    expect(upload).not.toHaveBeenCalled();
    expect(insertRow).not.toHaveBeenCalled();
  });

  it("reports a failed photo with its reason", async () => {
    const { deps } = await mk();
    const bad = deps.copyDeps;
    deps.copyDeps = (r) => ({
      ...bad(r),
      fetchImpl: (async () =>
        new Response("<html>", { headers: { "content-type": "text/html" } })) as typeof fetch,
    });
    const out = await retryFieldcallPhotos(INSPECTION, deps);
    expect(out.copied).toBe(0);
    expect(out.failed).toHaveLength(2);
  });

  it("throws not_ready when the payload is header-only, and records nothing", async () => {
    const { deps, record } = await mk({
      getPayload: vi.fn(async () => ({
        kind: "header_only" as const,
        header: withPhotos().payload,
        contractVersion: 2,
        jobUrl: null,
      })),
    });
    await expect(retryFieldcallPhotos(INSPECTION, deps)).rejects.toMatchObject({
      code: "not_ready",
    });
    expect(record).not.toHaveBeenCalled();
  });

  it("passes FieldCall errors through", async () => {
    const { deps } = await mk({
      getPayload: vi.fn(async () => Promise.reject(new FieldcallError("not_found"))),
    });
    await expect(retryFieldcallPhotos(INSPECTION, deps)).rejects.toBeInstanceOf(FieldcallError);
  });

  it("tech names match what the import writes", () => {
    expect(techShortNamesOf([{ name: "Mike  Ruiz" }, { name: "Mike Ruiz" }, { name: "Ana" }])).toBe(
      "Mike R., Ana",
    );
  });
});
