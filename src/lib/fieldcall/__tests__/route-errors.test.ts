import { describe, expect, it } from "vitest";
import { FieldcallError, type FieldcallErrorCode } from "../errors";
import { errorResponse, fieldcallErrorResponse, internalErrorResponse } from "../route-errors";

type Ctx = "list" | "import" | "photos";
const rows: Array<[FieldcallErrorCode, Ctx, number, string, RegExp]> = [
  ["not_configured", "list", 503, "fieldcall_not_configured", /isn't set up/],
  ["auth_failed", "import", 502, "fieldcall_auth_failed", /rejected the connection key/],
  ["rate_limited", "photos", 503, "fieldcall_rate_limited", /busy/],
  ["unavailable", "list", 503, "fieldcall_unavailable", /isn't answering/],
  ["bad_response", "import", 502, "fieldcall_bad_response", /couldn't read/],
  ["contract_mismatch", "photos", 502, "fieldcall_contract_mismatch", /disagree/],
  ["not_found", "list", 503, "fieldcall_unavailable", /isn't available|isn't answering/],
  ["not_found", "import", 404, "fieldcall_job_not_found", /isn't available in FieldCall anymore/],
  ["not_found", "photos", 404, "fieldcall_job_not_found", /isn't available in FieldCall anymore/],
  ["not_ready", "import", 422, "not_importable", /isn't finished in FieldCall yet/],
  ["not_ready", "photos", 422, "not_importable", /isn't finished in FieldCall yet/],
];

describe("fieldcallErrorResponse", () => {
  it.each(rows)("%s in %s → %i %s", async (code, ctx, status, route, text) => {
    const res = fieldcallErrorResponse(new FieldcallError(code, 418, 3), ctx);
    expect(res.status).toBe(status);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body.code).toBe(route);
    expect(body.error).toMatch(text);
    // nothing from FieldCall (status, issue count, message) is forwarded
    expect(JSON.stringify(body)).not.toMatch(/418|HTTP|FieldCall rate|\(3\)/);
  });
  it("rate_limited carries retryAfterSeconds 60", async () => {
    const body = await fieldcallErrorResponse(new FieldcallError("rate_limited"), "list").json();
    expect(body.retryAfterSeconds).toBe(60);
  });
  it("no message contains a technical term", async () => {
    for (const [code, ctx] of rows) {
      const body = await fieldcallErrorResponse(new FieldcallError(code), ctx).json();
      expect(body.error).not.toMatch(/\b(HTTP|JSON|schema|zod|401|403|404|500|API key|bearer)\b/i);
    }
  });
});

describe("errorResponse / internalErrorResponse", () => {
  it("always no-store", async () => {
    const res = errorResponse(409, "already_imported", "x", { retryAfterSeconds: 5 });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      error: "x",
      code: "already_imported",
      retryAfterSeconds: 5,
    });
    const i = internalErrorResponse();
    expect(i.status).toBe(500);
    expect((await i.json()).code).toBe("internal");
    expect(i.headers.get("Cache-Control")).toBe("no-store");
  });
});
