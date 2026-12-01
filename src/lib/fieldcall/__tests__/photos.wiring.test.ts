import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The production wiring of createPhotoCopyDeps, with the two outside boundaries mocked: the admin
 * storage client and the database. Everything between (argument passing, error shaping, lazy import)
 * is the real code.
 */
const { upload, remove, from, dbCalls } = vi.hoisted(() => {
  const upload = vi.fn();
  const remove = vi.fn();
  const from = vi.fn(() => ({ upload, remove }));
  return { upload, remove, from, dbCalls: [] as string[] };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from } }),
}));

vi.mock("@/lib/fieldcall/photo-store", () => ({
  insertFieldcallPhotoRow: vi.fn(async (_db: unknown, row: { sourceRef: string }) => {
    dbCalls.push(`insert:${row.sourceRef}`);
    return "inserted";
  }),
  listSourceRefs: vi.fn(async (_db: unknown, id: string) => {
    dbCalls.push(`list:${id}`);
    return new Set(["fcp-item:x"]);
  }),
  sourceRefRowExists: vi.fn(async (_db: unknown, id: string, ref: string) => {
    dbCalls.push(`exists:${id}:${ref}`);
    return true;
  }),
}));
vi.mock("@/lib/db", () => ({ db: { marker: "db" } }));

import { createPhotoCopyDeps } from "../photos";

beforeEach(() => {
  upload.mockReset();
  remove.mockReset();
  from.mockClear();
  dbCalls.length = 0;
});

describe("createPhotoCopyDeps (production wiring)", () => {
  const ORIGIN = "https://media.example.test";

  it("uploads to the inspection-media bucket with the options it was given and returns no error", async () => {
    upload.mockResolvedValue({ error: null });
    const deps = createPhotoCopyDeps({ mediaOrigin: ORIGIN });
    const bytes = Buffer.from("jpeg");
    const res = await deps.storage.upload("a/b.jpg", bytes, {
      contentType: "image/jpeg",
      upsert: true,
    });
    expect(res).toEqual({ error: null });
    expect(from).toHaveBeenCalledWith("inspection-media");
    expect(upload).toHaveBeenCalledWith("a/b.jpg", bytes, {
      contentType: "image/jpeg",
      upsert: true,
    });
  });

  it("carries the storage error message and statusCode through (the 409 check depends on it)", async () => {
    upload.mockResolvedValue({
      error: { message: "The resource already exists", statusCode: "409", name: "StorageApiError" },
    });
    const deps = createPhotoCopyDeps({ mediaOrigin: ORIGIN });
    const res = await deps.storage.upload("a/b.jpg", Buffer.from("x"), {
      contentType: "image/jpeg",
      upsert: false,
    });
    expect(res.error).toEqual({ message: "The resource already exists", statusCode: "409" });
  });

  it("removes through the same bucket", async () => {
    remove.mockResolvedValue({ data: [], error: null });
    const deps = createPhotoCopyDeps({ mediaOrigin: ORIGIN });
    await deps.storage.remove(["a/b.jpg"]);
    expect(from).toHaveBeenCalledWith("inspection-media");
    expect(remove).toHaveBeenCalledWith(["a/b.jpg"]);
  });

  it("insertRow, existingRefs and rowExists reach the store functions with the lazily imported db", async () => {
    const deps = createPhotoCopyDeps({ mediaOrigin: ORIGIN });
    const row = {
      inspectionId: "i1",
      type: "photo" as const,
      storagePath: "i1/septic-tank/x.jpg",
      label: "septic-tank",
      description: "d",
      sortOrder: 0,
      sourceRef: "fcp-item:abc",
    };
    expect(await deps.insertRow(row)).toBe("inserted");
    expect([...(await deps.existingRefs("i1"))]).toEqual(["fcp-item:x"]);
    expect(await deps.rowExists("i1", "fcp-item:abc")).toBe(true);
    expect(dbCalls).toEqual(["insert:fcp-item:abc", "list:i1", "exists:i1:fcp-item:abc"]);
  });

  it("refuses to build without a media origin (not_configured), and the default refetch finds nothing", async () => {
    expect(() => createPhotoCopyDeps({ mediaOrigin: "" })).toThrow();
    const deps = createPhotoCopyDeps({ mediaOrigin: ORIGIN });
    expect(await deps.refetchPhoto("adeq.tank.inlet_baffle")).toBeNull();
    expect(deps.mediaOrigin).toBe(ORIGIN);
  });
});
