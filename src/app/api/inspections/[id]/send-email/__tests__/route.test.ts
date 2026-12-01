import { beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const {
  mockGetUser,
  mockGetSession,
  mockCreateClient,
  mockDownload,
  mockCreateAdminClient,
  mockDbSelect,
  mockDbInsert,
  mockDbUpdate,
  mockResendSend,
} = vi.hoisted(() => {
  const mockGetUser = vi.fn();
  const mockGetSession = vi.fn();
  const mockDownload = vi.fn();
  const mockDbSelect = vi.fn();
  const mockDbInsert = vi.fn();
  const mockDbUpdate = vi.fn();
  const mockResendSend = vi.fn();

  const mockCreateClient = vi.fn().mockResolvedValue({
    auth: { getUser: mockGetUser, getSession: mockGetSession },
  });

  const mockCreateAdminClient = vi.fn().mockReturnValue({
    storage: { from: () => ({ download: mockDownload }) },
  });

  return {
    mockGetUser,
    mockGetSession,
    mockCreateClient,
    mockDownload,
    mockCreateAdminClient,
    mockDbSelect,
    mockDbInsert,
    mockDbUpdate,
    mockResendSend,
  };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: mockCreateClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mockCreateAdminClient }));

// Mock Resend — must export a class that can be instantiated with `new`
vi.mock("resend", () => {
  return {
    Resend: class MockResend {
      emails = { send: mockResendSend };
    },
  };
});

// Mock drizzle
vi.mock("@/lib/db", () => {
  const selectChain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn(() => mockDbSelect()),
  };

  const insertChain = {
    values: vi.fn(() => mockDbInsert()),
  };

  const updateChain = {
    set: vi.fn().mockReturnThis(),
    where: vi.fn(() => mockDbUpdate()),
  };

  return {
    db: {
      select: vi.fn(() => selectChain),
      insert: vi.fn(() => insertChain),
      update: vi.fn(() => updateChain),
    },
  };
});

vi.mock("@/lib/db/schema", () => ({
  inspections: { id: "id", customerEmail: "customer_email" },
  inspectionEmails: {},
  profiles: { id: "id", fullName: "full_name" },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((_col: unknown, val: unknown) => ({ _col, val })),
}));

vi.mock("@/lib/storage/pdf-storage", () => ({
  buildDownloadFilename: vi.fn(() => "123-Main-St_ADEQ_2026-03-03.pdf"),
}));

const { mockGate, mockPending, mockSync, mockAfter } = vi.hoisted(() => ({
  mockGate: vi.fn(),
  mockPending: vi.fn(),
  mockSync: vi.fn(),
  mockAfter: vi.fn(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mockAfter,
}));
vi.mock("@/lib/fieldcall/report-gate", () => ({
  checkReportPayment: mockGate,
  paymentGateMessage: () => "Payment is owed.",
}));
vi.mock("@/lib/fieldcall/report-sync", () => ({
  markReportSyncPending: mockPending,
  syncReportToFieldcall: mockSync,
}));

// ---------------------------------------------------------------------------
// Import the handler under test
// ---------------------------------------------------------------------------
import { POST } from "../route";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fakeAccessToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64");
  return `${header}.${body}.fakesig`;
}

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/inspections/insp-1/send-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeRawRequest(rawBody: string): Request {
  return new Request("http://localhost/api/inspections/insp-1/send-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody,
  });
}

function makeParams(id = "insp-1"): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

const VALID_USER = { id: "user-1", email: "admin@sewertime.com" };
const VALID_BODY = {
  recipientEmail: "customer@example.com",
  subject: "Your Inspection Report",
  personalNote: "Thank you for your business!",
};

const FINALIZED_INSPECTION = {
  id: "insp-1",
  inspectorId: "user-1",
  facilityAddress: "123 Main St",
  completedAt: new Date("2026-03-01"),
  finalizedPdfPath: "reports/insp-1/report.pdf",
  customerEmail: null,
};

// Small fake PDF buffer
function fakePdfBlob(): Blob {
  return new Blob([Buffer.alloc(100, "PDF")], { type: "application/pdf" });
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("RESEND_API_KEY", "re_test_key");
  vi.stubEnv("EMAIL_FROM_ADDRESS", "inspections@sewertime.com");

  // Default happy path
  mockGetUser.mockResolvedValue({ data: { user: VALID_USER } });
  mockGetSession.mockResolvedValue({
    data: {
      session: { access_token: fakeAccessToken({ user_role: "admin" }) },
    },
  });
  mockDbSelect.mockResolvedValue([FINALIZED_INSPECTION]);
  mockDownload.mockResolvedValue({ data: fakePdfBlob(), error: null });
  mockResendSend.mockResolvedValue({ data: { id: "email-123" }, error: null });
  mockDbInsert.mockResolvedValue(undefined);
  mockDbUpdate.mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("POST /api/inspections/[id]/send-email", () => {
  // -----------------------------------------------------------------------
  // 1. Authentication & Authorization
  // -----------------------------------------------------------------------
  describe("Authentication & Authorization", () => {
    it("returns 401 when user is not authenticated", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: null } });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(401);
    });

    it("returns 403 for field_tech role", async () => {
      mockGetSession.mockResolvedValueOnce({
        data: {
          session: { access_token: fakeAccessToken({ user_role: "field_tech" }) },
        },
      });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toMatch(/admin or office staff/i);
    });

    it("allows admin role", async () => {
      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(200);
    });

    it("allows office_staff role", async () => {
      mockGetSession.mockResolvedValueOnce({
        data: {
          session: { access_token: fakeAccessToken({ user_role: "office_staff" }) },
        },
      });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(200);
    });

    it("returns 403 when session decode fails", async () => {
      mockGetSession.mockResolvedValueOnce({
        data: { session: { access_token: "bad.token.here" } },
      });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(403);
    });

    it("returns 403 when no session exists", async () => {
      mockGetSession.mockResolvedValueOnce({
        data: { session: null },
      });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(403);
    });
  });

  // -----------------------------------------------------------------------
  // 2. Input validation
  // -----------------------------------------------------------------------
  describe("Input validation", () => {
    it("returns 400 for invalid JSON body", async () => {
      const res = await POST(makeRawRequest("not json"), makeParams());
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe("Invalid JSON body");
    });

    it("returns 400 when recipientEmail is missing", async () => {
      const res = await POST(makeRequest({ subject: "Test", personalNote: "" }), makeParams());
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/valid recipient email/i);
    });

    it("returns 400 when recipientEmail has no @ sign", async () => {
      const res = await POST(
        makeRequest({ recipientEmail: "not-an-email", subject: "Test" }),
        makeParams(),
      );
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/valid recipient email/i);
    });

    it("returns 400 when subject is missing", async () => {
      const res = await POST(makeRequest({ recipientEmail: "test@example.com" }), makeParams());
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/subject is required/i);
    });
  });

  // -----------------------------------------------------------------------
  // 3. Inspection lookup
  // -----------------------------------------------------------------------
  describe("Inspection lookup", () => {
    it("returns 404 when inspection does not exist", async () => {
      mockDbSelect.mockResolvedValueOnce([]);

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error).toBe("Inspection not found");
    });

    it("returns 400 when inspection has no finalized PDF", async () => {
      mockDbSelect.mockResolvedValueOnce([
        {
          ...FINALIZED_INSPECTION,
          finalizedPdfPath: null,
        },
      ]);

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/no finalized pdf/i);
    });
  });

  // -----------------------------------------------------------------------
  // 4. PDF download from storage
  // -----------------------------------------------------------------------
  describe("PDF download", () => {
    it("returns 500 when PDF download fails with error", async () => {
      mockDownload.mockResolvedValueOnce({
        data: null,
        error: { message: "Object not found" },
      });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toMatch(/failed to download pdf/i);
    });

    it("returns 500 when PDF download returns null data", async () => {
      mockDownload.mockResolvedValueOnce({ data: null, error: null });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(500);
    });

    it("returns 400 when PDF is too large (>35MB base64)", async () => {
      // Create a blob that would exceed 35MB when base64 encoded
      // 35MB / (4/3) = ~26.25MB raw. We need raw > 26.25MB.
      const largeBuffer = Buffer.alloc(27 * 1024 * 1024);
      const largeBlob = new Blob([largeBuffer], { type: "application/pdf" });
      mockDownload.mockResolvedValueOnce({ data: largeBlob, error: null });

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toMatch(/too large/i);
    });
  });

  // -----------------------------------------------------------------------
  // 5. Resend API integration
  // -----------------------------------------------------------------------
  describe("Resend email sending", () => {
    it("sends email via Resend with correct parameters", async () => {
      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(200);
      expect(mockResendSend).toHaveBeenCalledTimes(1);

      const sendArgs = mockResendSend.mock.calls[0][0];
      expect(sendArgs.to).toEqual(["customer@example.com"]);
      expect(sendArgs.subject).toBe("Your Inspection Report");
      expect(sendArgs.attachments).toHaveLength(1);
      expect(sendArgs.attachments[0].filename).toBe("123-Main-St_ADEQ_2026-03-03.pdf");
    });

    it("includes personal note in email body when provided", async () => {
      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(200);

      const sendArgs = mockResendSend.mock.calls[0][0];
      expect(sendArgs.text).toContain("Thank you for your business!");
    });

    it("omits personal note section when not provided", async () => {
      const body = { ...VALID_BODY, personalNote: undefined };
      const res = await POST(makeRequest(body), makeParams());
      expect(res.status).toBe(200);

      const sendArgs = mockResendSend.mock.calls[0][0];
      // Should still have the standard email body without the note
      expect(sendArgs.text).toContain("inspection report");
    });

    it("returns 500 when Resend API throws Error", async () => {
      mockResendSend.mockRejectedValueOnce(new Error("API rate limit exceeded"));

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toMatch(/failed to send email/i);
      expect(json.error).not.toContain("API rate limit exceeded");
    });

    describe.each([
      ["PDF attachment mode", {}],
      ["summary link mode", { summaryUrl: "https://example.test/summary/abc" }],
    ])("when Resend reports a failure without throwing (%s)", (_label, extra) => {
      const body = { ...VALID_BODY, ...extra };

      it("returns 502 and does not record the send when Resend returns an error", async () => {
        mockResendSend.mockResolvedValueOnce({
          data: null,
          error: { name: "validation_error", message: "The to field is invalid" },
        });

        const res = await POST(makeRequest(body), makeParams());
        expect(res.status).toBe(502);
        const json = await res.json();
        expect(json.error).toMatch(/failed to send email/i);
        expect(json.error).not.toContain("The to field is invalid");
        expect(json.success).toBeUndefined();

        const { db } = await import("@/lib/db");
        expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
        expect(vi.mocked(db.update)).not.toHaveBeenCalled();
      });

      it("returns 502 and does not record the send when Resend returns no id and no error", async () => {
        mockResendSend.mockResolvedValueOnce({ data: null, error: null });

        const res = await POST(makeRequest(body), makeParams());
        expect(res.status).toBe(502);
        const json = await res.json();
        expect(json.error).toMatch(/failed to send email/i);

        const { db } = await import("@/lib/db");
        expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
        expect(vi.mocked(db.update)).not.toHaveBeenCalled();
      });

      it("does not log the recipient address when Resend returns an error", async () => {
        const spy = vi.spyOn(console, "error").mockImplementation(() => {});
        mockResendSend.mockResolvedValueOnce({
          data: null,
          error: { name: "rate_limit_exceeded", message: "Too many requests" },
        });

        await POST(makeRequest(body), makeParams());

        const logged = JSON.stringify(spy.mock.calls);
        expect(logged).toContain("rate_limit_exceeded");
        expect(logged).not.toContain("customer@example.com");
        spy.mockRestore();
      });

      it("still records the send when Resend returns an id", async () => {
        const res = await POST(makeRequest(body), makeParams());
        expect(res.status).toBe(200);

        const { db } = await import("@/lib/db");
        expect(vi.mocked(db.insert)).toHaveBeenCalledTimes(1);
      });
    });

    it("returns 500 with generic message when non-Error is thrown", async () => {
      mockResendSend.mockRejectedValueOnce("unexpected error");

      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toMatch(/please try again/i);
    });
  });

  // -----------------------------------------------------------------------
  // 6. Post-send record keeping
  // -----------------------------------------------------------------------
  describe("Post-send record keeping", () => {
    it("returns success with sentAt timestamp", async () => {
      const res = await POST(makeRequest(VALID_BODY), makeParams());
      expect(res.status).toBe(200);
      const json = await res.json();

      expect(json.success).toBe(true);
      expect(json.sentAt).toBeDefined();
      // Verify it's a valid ISO date string
      expect(new Date(json.sentAt).toISOString()).toBe(json.sentAt);
    });

    it("records email send history in database", async () => {
      await POST(makeRequest(VALID_BODY), makeParams());

      const { db } = await import("@/lib/db");
      expect(vi.mocked(db.insert)).toHaveBeenCalled();
    });

    it("updates customerEmail on the inspection", async () => {
      await POST(makeRequest(VALID_BODY), makeParams());

      const { db } = await import("@/lib/db");
      expect(vi.mocked(db.update)).toHaveBeenCalled();
    });

    it("marks the FieldCall email entry edited when another address is used, and leaves it when the same one is", async () => {
      const { db } = await import("@/lib/db");
      const entry = {
        source: "fieldcall",
        state: "prefilled",
        kind: "fill",
        value: "pat@example.test",
        confidence: 1,
        explanation: "Customer email from the FieldCall job",
        recordId: "fcp-customer-email",
        at: "2026-12-01T00:00:00.000Z",
      };
      const withEntry = {
        ...FINALIZED_INSPECTION,
        customerEmail: "pat@example.test",
        fieldProvenance: { customerEmail: entry },
      };
      mockDbSelect.mockResolvedValue([withEntry]);
      await POST(makeRequest(VALID_BODY), makeParams());
      const sets = () =>
        vi
          .mocked(db.update)
          .mock.results.flatMap(
            (r) => (r.value as { set: { mock: { calls: unknown[][] } } }).set.mock.calls,
          );
      const first = sets().at(-1)?.[0] as {
        customerEmail: string;
        fieldProvenance?: Record<string, { state: string }>;
      };
      expect(first.customerEmail).toBe("customer@example.com");
      expect(first.fieldProvenance?.customerEmail.state).toBe("edited");

      vi.clearAllMocks();
      mockDbSelect.mockResolvedValue([withEntry]);
      await POST(makeRequest({ ...VALID_BODY, recipientEmail: "Pat@Example.test" }), makeParams());
      const second = sets().at(-1)?.[0] as { fieldProvenance?: unknown };
      expect(second.fieldProvenance).toBeUndefined();
    });

    it("does not record email history if Resend fails", async () => {
      mockResendSend.mockRejectedValueOnce(new Error("Resend failed"));

      await POST(makeRequest(VALID_BODY), makeParams());

      const { db } = await import("@/lib/db");
      expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
    });
  });
});

describe("FieldCall payment gate", () => {
  it("blocks a linked report when payment is owed", async () => {
    mockDbSelect.mockResolvedValue([
      { ...FINALIZED_INSPECTION, fcpJobId: "linked", fcpJobNumber: "J1" },
    ]);
    mockGate.mockResolvedValue({ ok: false, code: "payment_owed", balanceCents: 100 });
    const response = await POST(makeRequest(VALID_BODY), makeParams());
    expect(response.status).toBe(409);
    expect(mockResendSend).not.toHaveBeenCalled();
    expect(mockDbInsert).not.toHaveBeenCalled();
  });
  it("schedules the sync after a confirmed send with an idempotency key", async () => {
    const sendId = "11111111-1111-4111-8111-111111111111";
    mockDbSelect
      .mockResolvedValueOnce([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }])
      .mockResolvedValueOnce([{ fullName: "Office User" }]);
    const response = await POST(
      makeRequest({ ...VALID_BODY, confirmUnpaid: true, sendId }),
      makeParams(),
    );
    expect(response.status).toBe(200);
    expect(mockGate).not.toHaveBeenCalled();
    expect(mockResendSend.mock.calls[0][1]).toEqual({
      idempotencyKey: `inspection-email/insp-1/${sendId}`,
    });
    expect(mockPending).toHaveBeenCalledWith("insp-1", FINALIZED_INSPECTION.completedAt);
    expect(mockAfter).toHaveBeenCalledOnce();
    await mockAfter.mock.calls[0][0]();
    expect(mockSync).toHaveBeenCalledWith(
      expect.objectContaining({
        inspectionId: "insp-1",
        sentByName: "Office User",
        expectedCompletedAt: FINALIZED_INSPECTION.completedAt,
        expectedSha256: expect.any(String),
      }),
    );
  });
  it.each(["no_invoice", "payment_unknown"])("blocks %s until confirmed", async (code) => {
    mockDbSelect.mockResolvedValue([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }]);
    mockGate.mockResolvedValue({ ok: false, code });
    const response = await POST(makeRequest(VALID_BODY), makeParams());
    expect(response.status).toBe(409);
    expect(mockResendSend).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
  });
  it("schedules summary mode without an emailed hash even when pending fails", async () => {
    mockDbSelect
      .mockResolvedValueOnce([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }])
      .mockResolvedValueOnce([{ fullName: "Office" }]);
    mockGate.mockResolvedValue({ ok: true });
    mockPending.mockRejectedValueOnce(new Error("db failure"));
    const response = await POST(
      makeRequest({ ...VALID_BODY, summaryUrl: "https://example.test/summary" }),
      makeParams(),
    );
    expect(response.status).toBe(200);
    await mockAfter.mock.calls[0][0]();
    expect(mockSync).toHaveBeenCalledWith(expect.objectContaining({ expectedSha256: undefined }));
  });
  it.each([
    undefined,
    "https://example.test/summary",
  ])("does not schedule sync when Resend rejects (%s)", async (summaryUrl) => {
    mockDbSelect.mockResolvedValue([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }]);
    mockResendSend.mockResolvedValueOnce({
      data: null,
      error: { name: "validation_error", statusCode: 422, message: "private" },
    });
    const response = await POST(
      makeRequest({ ...VALID_BODY, summaryUrl, confirmUnpaid: true }),
      makeParams(),
    );
    expect(response.status).toBe(502);
    expect(mockDbInsert).not.toHaveBeenCalled();
    expect(mockPending).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
  });
  it.each([
    { confirmUnpaid: "yes" },
    { sendId: "abc" },
  ])("rejects invalid confirmation or send id", async (body) => {
    expect((await POST(makeRequest({ ...VALID_BODY, ...body }), makeParams())).status).toBe(400);
  });
  it.each([
    undefined,
    "https://example.test/summary",
  ])("does not schedule a linked sync when Resend returns no id", async (summaryUrl) => {
    mockDbSelect.mockResolvedValue([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }]);
    mockResendSend.mockResolvedValueOnce({ data: {}, error: null });
    const response = await POST(
      makeRequest({ ...VALID_BODY, summaryUrl, confirmUnpaid: true }),
      makeParams(),
    );
    expect(response.status).toBe(502);
    expect(mockDbInsert).not.toHaveBeenCalled();
    expect(mockPending).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
  });
  it("uses the same provider idempotency key for a repeated request", async () => {
    const sendId = "11111111-1111-4111-8111-111111111111";
    mockDbSelect.mockImplementation(() =>
      Promise.resolve([{ ...FINALIZED_INSPECTION, fcpJobId: "linked", fullName: "Office" }]),
    );
    const body = { ...VALID_BODY, sendId, confirmUnpaid: true };
    expect((await POST(makeRequest(body), makeParams())).status).toBe(200);
    expect((await POST(makeRequest(body), makeParams())).status).toBe(200);
    expect(mockResendSend).toHaveBeenCalledTimes(2);
    expect(mockResendSend.mock.calls[0][1]).toEqual(mockResendSend.mock.calls[1][1]);
  });
  it.each([
    undefined,
    "https://example.test/summary",
  ])("never records a linked send when Resend throws", async (summaryUrl) => {
    mockDbSelect.mockResolvedValue([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }]);
    mockResendSend.mockRejectedValueOnce(new Error("private"));
    const response = await POST(
      makeRequest({ ...VALID_BODY, summaryUrl, confirmUnpaid: true }),
      makeParams(),
    );
    expect(response.status).toBe(500);
    expect(mockDbInsert).not.toHaveBeenCalled();
    expect(mockPending).not.toHaveBeenCalled();
    expect(mockAfter).not.toHaveBeenCalled();
  });
});

it.each([
  "insert",
  "update",
])("continues the sync after accepted email when %s fails", async (operation) => {
  mockDbSelect
    .mockResolvedValueOnce([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }])
    .mockResolvedValueOnce([{ fullName: "Office" }]);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  if (operation === "insert") mockDbInsert.mockRejectedValueOnce(new Error("private"));
  else mockDbUpdate.mockRejectedValueOnce(new Error("private"));
  const response = await POST(makeRequest({ ...VALID_BODY, confirmUnpaid: true }), makeParams());
  expect(response.status).toBe(200);
  expect(mockPending).toHaveBeenCalled();
  expect(mockAfter).toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).toContain("name=Error");
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  log.mockRestore();
});

describe.each([false, true])("failure matrix linked=%s", (linked) => {
  describe.each([false, true])("summary=%s", (summary) => {
    it.each(["rejected", "missing_id", "throws"])("records nothing for %s", async (failure) => {
      mockDbSelect.mockResolvedValue([
        { ...FINALIZED_INSPECTION, fcpJobId: linked ? "linked" : null },
      ]);
      if (failure === "throws") mockResendSend.mockRejectedValueOnce(new Error("private"));
      else if (failure === "missing_id")
        mockResendSend.mockResolvedValueOnce({ data: {}, error: null });
      else
        mockResendSend.mockResolvedValueOnce({
          data: null,
          error: { name: "validation_error", message: "private" },
        });
      const response = await POST(
        makeRequest({
          ...VALID_BODY,
          confirmUnpaid: true,
          ...(summary ? { summaryUrl: "https://example.test/summary" } : {}),
        }),
        makeParams(),
      );
      expect(response.status).toBe(failure === "throws" ? 500 : 502);
      expect(mockDbInsert).not.toHaveBeenCalled();
      expect(mockDbUpdate).not.toHaveBeenCalled();
      expect(mockPending).not.toHaveBeenCalled();
      expect(mockAfter).not.toHaveBeenCalled();
    });
  });
});

it("passes the emailed version to a pending mark after the report reopens", async () => {
  let pending: string | null = null;
  const reopened = { completedAt: null, finalizedPdfPath: null };
  mockDbSelect
    .mockResolvedValueOnce([{ ...FINALIZED_INSPECTION, fcpJobId: "linked" }])
    .mockResolvedValueOnce([{ fullName: "Office" }]);
  mockPending.mockImplementationOnce(async (_id, expected) => {
    expect(expected).toEqual(FINALIZED_INSPECTION.completedAt);
    if (reopened.finalizedPdfPath && reopened.completedAt === expected) pending = "pending";
  });
  expect(
    (await POST(makeRequest({ ...VALID_BODY, confirmUnpaid: true }), makeParams())).status,
  ).toBe(200);
  expect(pending).toBeNull();
});
