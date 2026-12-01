import { beforeEach, describe, expect, it, vi } from "vitest";
import { FieldcallError, type FieldcallErrorCode } from "@/lib/fieldcall/errors";
import { __resetRateLimitForTests } from "@/lib/fieldcall/rate-limit";

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserRole: vi.fn(),
  load: vi.fn(),
  retry: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: m.getUser } }),
}));
// Same rule as the real checkInspectionAccess (owner, else admin/office_staff), driven by the mocked role
vi.mock("@/lib/supabase/auth-helpers", () => ({
  getUserRole: m.getUserRole,
  checkInspectionAccess: async (_s: unknown, userId: string, inspectorId: string) => {
    const role = await m.getUserRole();
    return { allowed: userId === inspectorId || role === "admin" || role === "office_staff", role };
  },
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/fieldcall/import-store", () => ({ loadLinkedInspection: m.load }));
vi.mock("@/lib/fieldcall/photo-retry", () => ({ retryFieldcallPhotos: m.retry }));

import { maxDuration, POST } from "../route";

const ID = "0b9f1c52-7a8e-4a55-9a43-1d2f3e4a5b6c";
const JOB = "3f6ce4db-2fbc-4607-8cb6-69030e616d6b";
const ME = "11111111-1111-4111-8111-111111111111";
const linked = (over: Record<string, unknown> = {}) => ({
  id: ID,
  inspectorId: ME,
  status: "draft",
  fcpJobId: JOB,
  fcpJobNumber: "J260176",
  fcpImportIssues: [],
  ...over,
});
const call = (id = ID) =>
  POST(new Request("http://localhost/x", { method: "POST" }), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  __resetRateLimitForTests();
  m.getUser.mockResolvedValue({ data: { user: { id: ME } } });
  m.getUserRole.mockResolvedValue("field_tech");
  m.load.mockResolvedValue(linked());
  m.retry.mockResolvedValue({ copied: 1, already: 1, failed: [] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("POST /api/inspections/[id]/fieldcall/photos", () => {
  it("maxDuration is 120", () => expect(maxDuration).toBe(120));

  describe("a body it never reads is still checked", () => {
    const withBody = (body: string, headers: Record<string, string>) =>
      POST(
        new Request("http://localhost/x", {
          method: "POST",
          body,
          headers: { "Content-Length": String(new TextEncoder().encode(body).length), ...headers },
        }),
        { params: Promise.resolve({ id: ID }) },
      );
    it("415 for a body that is not JSON; nothing loaded, no photo work", async () => {
      const res = await withBody("hello", { "Content-Type": "text/plain" });
      expect(res.status).toBe(415);
      expect((await res.json()).code).toBe("unsupported_media_type");
      expect(m.load).not.toHaveBeenCalled();
      expect(m.retry).not.toHaveBeenCalled();
    });
    it("413 for a body over 10 KB", async () => {
      const res = await withBody(JSON.stringify({ a: "x".repeat(10_300) }), {
        "Content-Type": "application/json",
      });
      expect(res.status).toBe(413);
      expect(m.retry).not.toHaveBeenCalled();
    });
    it("a small JSON body and no body at all both work", async () => {
      expect((await withBody("{}", { "Content-Type": "application/json" })).status).toBe(200);
      expect((await call()).status).toBe(200);
    });
  });

  it("401 signed out; nothing loaded", async () => {
    m.getUser.mockResolvedValue({ data: { user: null } });
    expect((await call()).status).toBe(401);
    expect(m.load).not.toHaveBeenCalled();
  });
  it("403 for a user with no app role", async () => {
    m.getUserRole.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
    expect(m.load).not.toHaveBeenCalled();
  });
  it("404 not_linked for a bad id, a missing inspection and one without a FieldCall link", async () => {
    expect((await call("nope")).status).toBe(404);
    m.load.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
    m.load.mockResolvedValue(linked({ fcpJobId: null }));
    const res = await call();
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("not_linked");
    expect(m.retry).not.toHaveBeenCalled();
  });
  it("403 for a field tech who does not own the inspection; FieldCall not called", async () => {
    m.load.mockResolvedValue(linked({ inspectorId: "someone-else" }));
    expect((await call()).status).toBe(403);
    expect(m.retry).not.toHaveBeenCalled();
  });
  it("the owning field tech and office staff are allowed", async () => {
    expect((await call()).status).toBe(200);
    m.getUserRole.mockResolvedValue("office_staff");
    m.load.mockResolvedValue(linked({ inspectorId: "someone-else" }));
    expect((await call()).status).toBe(200);
  });
  it("409 not_draft once the report is submitted", async () => {
    m.load.mockResolvedValue(linked({ status: "submitted" }));
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("not_draft");
    expect(m.retry).not.toHaveBeenCalled();
  });
  it("200 with the counts, passing the link and nothing else", async () => {
    const res = await call();
    expect(await res.json()).toEqual({ copied: 1, already: 1, failed: [] });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(m.retry).toHaveBeenCalledWith({
      id: ID,
      fcpJobId: JOB,
      fcpJobNumber: "J260176",
      importIssues: [],
    });
  });
  it("hands the stored issues to the retry so every marker can be settled", async () => {
    const marker = {
      kind: "photo",
      key: "adeq.tank.inlet_baffle",
      reason: "still_copying",
      at: "2026-12-01T09:00:00.000Z",
    };
    m.load.mockResolvedValue(linked({ fcpImportIssues: [marker] }));
    await call();
    expect(m.retry.mock.calls[0][0].importIssues).toEqual([marker]);
  });
  it("passes failed photos through with their reason", async () => {
    m.retry.mockResolvedValue({
      copied: 0,
      already: 0,
      failed: [{ key: "adeq.tank.inlet_baffle", reason: "heic_unsupported" }],
    });
    expect((await (await call()).json()).failed).toEqual([
      { key: "adeq.tank.inlet_baffle", reason: "heic_unsupported" },
    ]);
  });
  it.each<[FieldcallErrorCode, number, string]>([
    ["not_ready", 422, "not_importable"],
    ["not_found", 404, "fieldcall_job_not_found"],
    ["unavailable", 503, "fieldcall_unavailable"],
    ["auth_failed", 502, "fieldcall_auth_failed"],
  ])("FieldCall %s → %i %s", async (code, status, route) => {
    m.retry.mockRejectedValue(new FieldcallError(code));
    const res = await call();
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(route);
  });
  it("an unexpected error is a 500 with a fixed message", async () => {
    m.retry.mockRejectedValue(new TypeError("TESTTOKEN"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("TESTTOKEN");
  });
  it("a database error is a 500 and logged safely", async () => {
    m.load.mockRejectedValue(
      Object.assign(new Error("Failed query params: Pat Lopez"), { cause: { code: "08006" } }),
    );
    const res = await call();
    expect(res.status).toBe(500);
    expect(
      JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls),
    ).not.toContain("Pat Lopez");
  });
  it("the 11th retry in a minute gets 429 and FieldCall is not called again", async () => {
    for (let i = 0; i < 10; i++) expect((await call()).status).toBe(200);
    m.retry.mockClear();
    const res = await call();
    expect(res.status).toBe(429);
    expect((await res.json()).retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(m.retry).not.toHaveBeenCalled();
  });
});
