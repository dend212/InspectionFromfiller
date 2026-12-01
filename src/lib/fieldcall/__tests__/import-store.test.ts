import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  selectResult: vi.fn(),
  returning: vi.fn(),
  conflict: vi.fn(),
  txExecute: vi.fn(),
  txUpdateSet: vi.fn(),
}));

vi.mock("@/lib/db", () => {
  // every select chain ends in an awaitable; .limit() / .orderBy() / .innerJoin() / .leftJoin() chain on
  // One real Promise per select(); every builder method returns it, so awaiting it consumes one result
  const chain = (): Promise<unknown> => {
    const p: Promise<unknown> = Promise.resolve().then(() => m.selectResult());
    for (const k of ["from", "where", "limit", "orderBy", "innerJoin", "leftJoin"]) {
      Object.assign(p, { [k]: vi.fn(() => p) });
    }
    return p;
  };
  const insertChain = {
    values: vi.fn(() => insertChain),
    onConflictDoNothing: (...a: unknown[]) => {
      m.conflict(...a);
      return insertChain;
    },
    returning: m.returning,
  };
  const tx = {
    execute: m.txExecute,
    select: vi.fn(() => chain()),
    update: vi.fn(() => ({
      set: (v: unknown) => ({ where: () => Promise.resolve(m.txUpdateSet(v)) }),
    })),
  };
  return {
    db: {
      select: vi.fn(() => chain()),
      selectDistinct: vi.fn(() => chain()),
      insert: vi.fn(() => insertChain),
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    },
  };
});

import { db } from "@/lib/db";
import {
  findInspectionsByFcpJobIds,
  insertFieldcallPhotoRow,
  loadInspectorCandidates,
  loadLinkedInspection,
  replacePhotoIssues,
  resolveInspector,
} from "../import-store";

const D = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-01T10:00:00.000Z";
beforeEach(() => {
  vi.clearAllMocks();
  m.selectResult.mockReset();
});

describe("findInspectionsByFcpJobIds", () => {
  it("skips the query for no ids", async () => {
    expect(await findInspectionsByFcpJobIds([])).toEqual([]);
    expect(db.select).not.toHaveBeenCalled();
  });
});

describe("insertFieldcallPhotoRow", () => {
  const row = {
    inspectionId: "i1",
    type: "photo" as const,
    storagePath: "i1/septic-tank/x.jpg",
    label: "septic-tank" as const,
    description: "d",
    sortOrder: 0,
    sourceRef: "fcp-item:a",
  };
  it("returns exists when ON CONFLICT DO NOTHING returned no row", async () => {
    m.returning.mockResolvedValue([]);
    expect(await insertFieldcallPhotoRow(row)).toBe("exists");
    expect(m.conflict).toHaveBeenCalled();
  });
  it("returns inserted when a row came back", async () => {
    m.returning.mockResolvedValue([{ id: "m1" }]);
    expect(await insertFieldcallPhotoRow(row)).toBe("inserted");
  });
});

describe("loadInspectorCandidates", () => {
  it("includes the default inspector even when their role is office_staff, once, sorted by name", async () => {
    // first query: admin/field_tech profiles; second: the default profile
    m.selectResult.mockResolvedValueOnce([
      { id: "a", fullName: "Zed Admin" },
      { id: D, fullName: "Daniel Endres" },
    ]);
    const list = await loadInspectorCandidates(D);
    expect(list.map((p) => p.id)).toEqual([D, "a"]);
  });
  it("adds the default when the role query does not return them", async () => {
    m.selectResult
      .mockResolvedValueOnce([{ id: "a", fullName: "Zed Admin" }])
      .mockResolvedValueOnce([{ id: D, fullName: "Daniel Endres" }]);
    expect((await loadInspectorCandidates(D)).map((p) => p.id)).toEqual([D, "a"]);
  });
  it("works without a default", async () => {
    m.selectResult.mockResolvedValueOnce([{ id: "a", fullName: "Zed Admin" }]);
    expect(await loadInspectorCandidates(null)).toEqual([{ id: "a", fullName: "Zed Admin" }]);
  });
});

describe("resolveInspector", () => {
  it("accepts the default inspector without a role check", async () => {
    m.selectResult.mockResolvedValueOnce([{ id: D, fullName: "Daniel Endres" }]);
    expect(await resolveInspector(D, D)).toEqual({ id: D, fullName: "Daniel Endres" });
  });
  it("refuses an office_staff profile that is not the default", async () => {
    // role query finds nothing for this person
    m.selectResult.mockResolvedValueOnce([]);
    expect(await resolveInspector("44444444-4444-4444-8444-444444444444", D)).toBeNull();
  });
  it("accepts an admin or field_tech profile", async () => {
    m.selectResult.mockResolvedValueOnce([{ id: "a", fullName: "Zed Admin" }]);
    expect(await resolveInspector("a", D)).toEqual({ id: "a", fullName: "Zed Admin" });
  });
});

describe("loadLinkedInspection", () => {
  it("returns null when there is no row", async () => {
    m.selectResult.mockResolvedValueOnce([]);
    expect(await loadLinkedInspection("i1")).toBeNull();
  });
});

describe("replacePhotoIssues", () => {
  const stored = [
    { kind: "photo", key: "adeq.tank.inlet_baffle", reason: "fetch_failed", at: "t" },
    { kind: "override", reason: "x", at: "t" },
  ];
  it("locks the row, drops issues for photos now copied, adds new failures, dedupes", async () => {
    m.selectResult.mockResolvedValueOnce([{ issues: stored }]);
    await replacePhotoIssues(
      "i1",
      [
        { key: "adeq.tank.inlet_baffle", status: "copied" },
        { key: "adeq.tank.outlet_baffle", status: "failed", reason: "heic_unsupported" },
        { key: "adeq.tank.outlet_baffle", status: "failed", reason: "heic_unsupported" },
      ],
      NOW,
    );
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(m.txExecute).toHaveBeenCalledTimes(1); // SELECT … FOR UPDATE
    const written = m.txUpdateSet.mock.calls[0][0].fcpImportIssues;
    expect(written).toEqual([
      { kind: "override", reason: "x", at: "t" },
      { kind: "photo", key: "adeq.tank.outlet_baffle", reason: "heic_unsupported", at: NOW },
    ]);
  });
  it("caps the list at 100", async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({
      kind: "override",
      reason: `r${i}`,
      at: "t",
    }));
    m.selectResult.mockResolvedValueOnce([{ issues: many }]);
    await replacePhotoIssues(
      "i1",
      [{ key: "adeq.tank.inlet_baffle", status: "failed", reason: "bad_url" }],
      NOW,
    );
    expect(m.txUpdateSet.mock.calls[0][0].fcpImportIssues).toHaveLength(100);
  });
});
