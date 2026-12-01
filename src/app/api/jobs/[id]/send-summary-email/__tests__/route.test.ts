import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetUser,
  mockGetUserRole,
  mockSelectResults,
  mockInsert,
  mockUpdate,
  mockResendSend,
  mockLogActivity,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockGetUserRole: vi.fn(),
  mockSelectResults: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockResendSend: vi.fn(),
  mockLogActivity: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: mockGetUser } }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ getUserRole: mockGetUserRole }));
vi.mock("@/lib/app-url", () => ({ getAppUrl: () => "https://app.example.test" }));
vi.mock("@/lib/jobs/activity", () => ({ logJobActivity: mockLogActivity }));

vi.mock("resend", () => ({
  Resend: class MockResend {
    emails = { send: mockResendSend };
  },
}));

// Each select() consumes the next queued result: the job first, then the summary.
vi.mock("@/lib/db", () => {
  const makeChain = () => {
    const chain: Record<string, unknown> = {};
    chain.from = vi.fn(() => chain);
    chain.where = vi.fn(() => chain);
    chain.orderBy = vi.fn(() => chain);
    chain.limit = vi.fn(() => mockSelectResults());
    return chain;
  };
  return {
    db: {
      select: vi.fn(() => makeChain()),
      insert: vi.fn(() => ({ values: vi.fn(() => mockInsert()) })),
      update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(() => mockUpdate()) })) })),
    },
  };
});

vi.mock("@/lib/db/schema", () => ({
  jobEmails: {},
  jobSummaries: { jobId: "job_id", createdAt: "created_at" },
  jobs: { id: "id" },
}));
vi.mock("drizzle-orm", () => ({
  desc: vi.fn((c: unknown) => c),
  eq: vi.fn((c: unknown, v: unknown) => ({ c, v })),
}));

import { POST } from "../route";

const BODY = {
  recipientEmail: "customer@example.com",
  subject: "Service Visit Summary - 1 Main St",
};

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/jobs/job-1/send-summary-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const params = { params: Promise.resolve({ id: "job-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("RESEND_API_KEY", "re_test_key");
  vi.stubEnv("EMAIL_FROM_ADDRESS", "jobs@sewertime.com");
  mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  mockGetUserRole.mockResolvedValue("admin");
  mockSelectResults
    .mockResolvedValueOnce([
      { id: "job-1", serviceAddress: "1 Main St", city: "Phoenix", state: "AZ" },
    ])
    .mockResolvedValueOnce([{ token: "tok-abc" }]);
  mockResendSend.mockResolvedValue({ data: { id: "email-123" }, error: null });
  mockInsert.mockResolvedValue(undefined);
  mockUpdate.mockResolvedValue(undefined);
});

describe("POST /api/jobs/[id]/send-summary-email", () => {
  it("returns 403 for a field tech", async () => {
    mockGetUserRole.mockResolvedValueOnce("field_tech");
    const res = await POST(makeRequest(BODY), params);
    expect(res.status).toBe(403);
  });

  it("sends the summary link and records the send", async () => {
    const res = await POST(makeRequest(BODY), params);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);

    const args = mockResendSend.mock.calls[0][0];
    expect(args.to).toEqual(["customer@example.com"]);
    expect(args.text).toContain("https://app.example.test/jobs/summary/tok-abc");

    const { db } = await import("@/lib/db");
    expect(vi.mocked(db.insert)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(db.update)).toHaveBeenCalledTimes(1);
    expect(mockLogActivity).toHaveBeenCalledTimes(1);
  });

  it("returns 500 and records nothing when Resend throws", async () => {
    mockResendSend.mockRejectedValueOnce(new Error("API down"));
    const res = await POST(makeRequest(BODY), params);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("API down");

    const { db } = await import("@/lib/db");
    expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
    expect(mockLogActivity).not.toHaveBeenCalled();
  });

  describe("when Resend reports a failure without throwing", () => {
    it("returns 502 and records nothing when Resend returns an error", async () => {
      mockResendSend.mockResolvedValueOnce({
        data: null,
        error: { name: "validation_error", message: "The to field is invalid" },
      });
      const res = await POST(makeRequest(BODY), params);
      expect(res.status).toBe(502);
      const json = await res.json();
      expect(json.error).toMatch(/failed to send email/i);
      expect(json.error).not.toContain("The to field is invalid");
      expect(json.success).toBeUndefined();

      const { db } = await import("@/lib/db");
      expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
      expect(vi.mocked(db.update)).not.toHaveBeenCalled();
      expect(mockLogActivity).not.toHaveBeenCalled();
    });

    it("returns 502 and records nothing when Resend returns no id and no error", async () => {
      mockResendSend.mockResolvedValueOnce({ data: null, error: null });
      const res = await POST(makeRequest(BODY), params);
      expect(res.status).toBe(502);

      const { db } = await import("@/lib/db");
      expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
      expect(vi.mocked(db.update)).not.toHaveBeenCalled();
      expect(mockLogActivity).not.toHaveBeenCalled();
    });

    it("does not log the recipient address", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      mockResendSend.mockResolvedValueOnce({
        data: null,
        error: { name: "rate_limit_exceeded", message: "Too many requests" },
      });
      await POST(makeRequest(BODY), params);
      const logged = JSON.stringify(spy.mock.calls);
      expect(logged).toContain("rate_limit_exceeded");
      expect(logged).not.toContain("customer@example.com");
      spy.mockRestore();
    });
  });
});
