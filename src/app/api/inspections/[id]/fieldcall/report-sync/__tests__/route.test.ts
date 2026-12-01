import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  load: vi.fn(),
  pending: vi.fn(),
  sync: vi.fn(),
  token: vi.fn(),
}));
vi.mock("@/lib/fieldcall/route-auth", () => ({ requireFieldcallImporter: mocks.auth }));
vi.mock("@/lib/fieldcall/report-sync", () => ({
  loadReportSyncTarget: mocks.load,
  markReportSyncPending: mocks.pending,
  syncReportToFieldcall: mocks.sync,
}));
vi.mock("@/lib/fieldcall/rate-limit", () => ({ takeToken: mocks.token }));

import { POST } from "../route";

const id = "11111111-1111-4111-8111-111111111111";
const request = () => new Request("http://localhost", { method: "POST" });
const params = { params: Promise.resolve({ id }) };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ ok: true, user: { id }, role: "admin" });
  mocks.token.mockReturnValue({ ok: true });
});
describe("report sync retry", () => {
  it("refuses reports not emailed after finalization", async () => {
    mocks.load.mockResolvedValue({
      id,
      fcpJobId: id,
      finalizedPdfPath: "report",
      completedAt: new Date(),
      sentAt: null,
    });
    expect((await POST(request(), params)).status).toBe(409);
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it("uses the original sender for a qualifying email", async () => {
    const completedAt = new Date();
    mocks.load.mockResolvedValue({
      id,
      fcpJobId: id,
      finalizedPdfPath: "report",
      completedAt,
      sentAt: completedAt,
      sentByName: "Original sender",
    });
    mocks.sync.mockResolvedValue({ status: "done", error: null });
    expect((await POST(request(), params)).status).toBe(200);
    expect(mocks.pending).toHaveBeenCalledWith(id, completedAt);
    expect(mocks.sync).toHaveBeenCalledWith(
      expect.objectContaining({ sentByName: "Original sender", expectedCompletedAt: completedAt }),
    );
  });
  it("rejects a field tech and an unlinked target", async () => {
    mocks.auth.mockResolvedValueOnce({ ok: true, user: { id }, role: "field_tech" });
    expect((await POST(request(), params)).status).toBe(403);
    mocks.load.mockResolvedValueOnce(null);
    expect((await POST(request(), params)).status).toBe(404);
  });
  it("rejects missing PDFs and enforces the retry limit", async () => {
    mocks.load.mockResolvedValueOnce({
      id,
      fcpJobId: id,
      finalizedPdfPath: null,
      completedAt: null,
    });
    expect((await POST(request(), params)).status).toBe(409);
    mocks.load.mockResolvedValueOnce({
      id,
      fcpJobId: id,
      finalizedPdfPath: "report",
      completedAt: new Date(),
      sentAt: new Date(),
    });
    mocks.token.mockReturnValueOnce({ ok: false, retryAfterSeconds: 60 });
    expect((await POST(request(), params)).status).toBe(429);
  });
  it("requires a session and a valid inspection id", async () => {
    mocks.auth.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await POST(request(), params)).status).toBe(401);
    expect((await POST(request(), { params: Promise.resolve({ id: "invalid" }) })).status).toBe(
      404,
    );
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it("limits the eleventh retry in one minute", async () => {
    const limiter = await vi.importActual<typeof import("@/lib/fieldcall/rate-limit")>(
      "@/lib/fieldcall/rate-limit",
    );
    limiter.__resetRateLimitForTests();
    mocks.token.mockImplementation(limiter.takeToken);
    mocks.load.mockResolvedValue({
      id,
      fcpJobId: id,
      finalizedPdfPath: "report",
      completedAt: new Date(),
      sentAt: new Date(),
    });
    mocks.sync.mockResolvedValue({ status: "done", error: null });
    for (let i = 0; i < 10; i++) expect((await POST(request(), params)).status).toBe(200);
    expect((await POST(request(), params)).status).toBe(429);
    expect(mocks.sync).toHaveBeenCalledTimes(10);
  });
  it("returns superseded when the guarded write was skipped", async () => {
    mocks.load.mockResolvedValue({
      id,
      fcpJobId: id,
      finalizedPdfPath: "report",
      completedAt: new Date(),
      sentAt: new Date(),
    });
    mocks.sync.mockResolvedValue({ status: "superseded", error: null });
    const response = await POST(request(), params);
    expect((await response.json()).status).toBe("superseded");
  });
  it("passes the loaded version to the pending mark after reopening", async () => {
    let pending: string | null = null;
    const completedAt = new Date("2026-01-01T00:00:00Z");
    const reopened = { completedAt: null, finalizedPdfPath: null };
    mocks.load.mockResolvedValue({
      id,
      fcpJobId: id,
      finalizedPdfPath: "report",
      completedAt,
      sentAt: completedAt,
    });
    mocks.pending.mockImplementationOnce(async (_id, expected) => {
      expect(expected).toEqual(completedAt);
      if (reopened.finalizedPdfPath && reopened.completedAt === expected) pending = "pending";
    });
    mocks.sync.mockResolvedValue({ status: "superseded", error: null });
    expect((await POST(request(), params)).status).toBe(200);
    expect(pending).toBeNull();
  });
});
