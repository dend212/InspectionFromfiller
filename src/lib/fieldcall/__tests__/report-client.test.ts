import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../config", () => ({
  getFieldcallConfig: () => ({ base: "https://fcp.example", key: "test-key" }),
}));

import { getFieldcallReportStatus, isRetryableFieldcallError, putFieldcallReport } from "../client";

const id = "11111111-1111-4111-8111-111111111111";
const body = {
  inspectionId: id,
  sentByName: "Office",
  pdf: {
    url: "https://example.test/path",
    sha256: "a".repeat(64),
    sizeBytes: 10,
    filename: "report.pdf",
  },
};
describe("report client", () => {
  beforeEach(() => vi.restoreAllMocks());
  it("gets status on the report route and rejects invalid ids", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          needsReport: true,
          holdUntilPaid: true,
          payment: "clear",
          balanceCents: 0,
          sentAt: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await getFieldcallReportStatus(id);
    expect(fetcher.mock.calls[0][0]).toBe(
      `https://fcp.example/api/integrations/iff/v1/adeq-jobs/${id}/report`,
    );
    await expect(getFieldcallReportStatus("bad")).rejects.toMatchObject({ code: "not_found" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("sends one PUT and returns a safe mapped error", async () => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ error: "hash_mismatch" }), { status: 422 }));
    const error = await putFieldcallReport(id, body, { timeoutMs: 1000 }).catch((e) => e);
    expect(error).toMatchObject({ code: "rejected", status: 422, fcpCode: "hash_mismatch" });
    expect(isRetryableFieldcallError(error)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "PUT", body: JSON.stringify(body) });
  });
});

it("bounds a PUT even if fetch ignores its abort signal", async () => {
  vi.useFakeTimers();
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const pending = putFieldcallReport(id, body, { timeoutMs: 1000 });
  const assertion = expect(pending).rejects.toMatchObject({ code: "unavailable" });
  await vi.advanceTimersByTimeAsync(1000);
  await assertion;
  vi.useRealTimers();
});

it("rejects oversized requests without fetch", async () => {
  vi.restoreAllMocks();
  const fetcher = vi.spyOn(globalThis, "fetch");
  await expect(
    putFieldcallReport(id, { ...body, sentByName: "a".repeat(17000) }, { timeoutMs: 1000 }),
  ).rejects.toMatchObject({ code: "bad_response" });
  expect(fetcher).not.toHaveBeenCalled();
});
it("does not expose unrecognized provider codes", async () => {
  vi.restoreAllMocks();
  const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ error: "<script>" }), { status: 422 }),
  );
  const error = await putFieldcallReport(id, body, { timeoutMs: 1000 }).catch((e) => e);
  expect(error.fcpCode).toBeUndefined();
  expect(JSON.stringify(spy.mock.calls)).not.toContain("<script>");
  spy.mockRestore();
});

it.each([
  [401, "unauthorized", "auth_failed"],
  [404, "not_found", "not_found"],
  [409, "job_not_finished", "not_ready"],
  [502, "pdf_fetch_failed", "unavailable"],
] as const)("maps report PUT status %i without internal retries", async (status, code, expected) => {
  vi.restoreAllMocks();
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ error: code }), { status }));
  const error = await putFieldcallReport(id, body, { timeoutMs: 1000 }).catch((e) => e);
  expect(error).toMatchObject({ code: expected, status });
  expect(isRetryableFieldcallError(error)).toBe(status === 502);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("bounds a stalled report GET by five seconds", async () => {
  vi.restoreAllMocks();
  vi.useFakeTimers();
  try {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    const assertion = expect(getFieldcallReportStatus(id)).rejects.toMatchObject({
      code: "unavailable",
    });
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  } finally {
    vi.useRealTimers();
  }
});
it("rejects a report GET with an extra response field", async () => {
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        needsReport: true,
        holdUntilPaid: false,
        payment: "clear",
        balanceCents: null,
        sentAt: null,
        extra: true,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );
  await expect(getFieldcallReportStatus(id)).rejects.toMatchObject({ code: "bad_response" });
});

it.each([201, 204])("handles status %i without retrying a malformed success", async (status) => {
  vi.restoreAllMocks();
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    status === 204
      ? new Response(null, { status })
      : new Response(JSON.stringify({ reportSentAt: "2026-01-01T00:00:00Z", pdf: "stored" }), {
          status,
          headers: { "content-type": "application/json" },
        }),
  );
  if (status === 201)
    expect((await putFieldcallReport(id, body, { timeoutMs: 1000 })).pdf).toBe("stored");
  else
    await expect(putFieldcallReport(id, body, { timeoutMs: 1000 })).rejects.toMatchObject({
      code: "bad_response",
    });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("keeps private request and response fields out of client logs", async () => {
  vi.restoreAllMocks();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "private_recipient_marker" }), { status: 422 }),
    );
    await putFieldcallReport(id, body, { timeoutMs: 1000 }).catch(() => {});
    const lines = JSON.stringify([warn.mock.calls, info.mock.calls, error.mock.calls]);
    for (const privateValue of [
      "test-key",
      body.pdf.url,
      body.pdf.sha256,
      "private_recipient_marker",
    ])
      expect(lines).not.toContain(privateValue);
  } finally {
    warn.mockRestore();
    info.mockRestore();
    error.mockRestore();
  }
});

it("keeps logs private for all report error status classes and transport failure", async () => {
  vi.restoreAllMocks();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetcher = vi.spyOn(globalThis, "fetch");
  try {
    for (const status of [400, 401, 403, 404, 409, 422, 429, 500, 502, 503]) {
      fetcher.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "private_recipient_marker" }), { status }),
      );
      await putFieldcallReport(id, body, { timeoutMs: 1000 }).catch(() => {});
    }
    fetcher.mockRejectedValueOnce(new Error("private_recipient_marker"));
    await putFieldcallReport(id, body, { timeoutMs: 1000 }).catch(() => {});
    const lines = JSON.stringify([warn.mock.calls, info.mock.calls, error.mock.calls]);
    for (const value of ["test-key", body.pdf.url, body.pdf.sha256, "private_recipient_marker"])
      expect(lines).not.toContain(value);
  } finally {
    vi.restoreAllMocks();
  }
});
