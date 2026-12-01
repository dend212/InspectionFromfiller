import { describe, expect, it, vi } from "vitest";
import { FieldcallError, type FieldcallErrorCode } from "../errors";
import { checkReportPayment, paymentGateMessage } from "../report-gate";

describe("report payment gate", () => {
  it.each([false, true])("handles payment states for hold %s", async (holdUntilPaid) => {
    for (const payment of ["clear", "owed", "no_invoice"] as const) {
      const getFieldcallReportStatus = vi
        .fn()
        .mockResolvedValue({ holdUntilPaid, payment, balanceCents: 5 });
      const gate = await checkReportPayment("job", { getFieldcallReportStatus });
      expect(gate.ok).toBe(!holdUntilPaid || payment === "clear");
    }
  });
  it("treats errors as unknown and formats amounts", async () => {
    expect(
      await checkReportPayment("job", {
        getFieldcallReportStatus: vi.fn().mockRejectedValue(new Error()),
      }),
    ).toEqual({ ok: false, code: "payment_unknown" });
    expect(paymentGateMessage({ ok: false, code: "payment_owed", balanceCents: 5 }, "J1")).toBe(
      "FieldCall shows $0.05 still owed on J1. ADEQ reports are held until paid.",
    );
    expect(paymentGateMessage({ ok: false, code: "no_invoice" }, null)).toBe(
      "There's no invoice in FieldCall for this job yet.",
    );
  });
  it.each([
    "not_configured",
    "auth_failed",
    "not_found",
    "not_ready",
    "rate_limited",
    "unavailable",
    "bad_response",
    "contract_mismatch",
    "rejected",
  ] as FieldcallErrorCode[])("treats %s as unknown", async (code) => {
    expect(
      await checkReportPayment("job", {
        getFieldcallReportStatus: vi.fn().mockRejectedValue(new FieldcallError(code)),
      }),
    ).toEqual({ ok: false, code: "payment_unknown" });
  });
  it("formats null and dollar balances without typographic dashes", () => {
    const messages = [
      paymentGateMessage({ ok: false, code: "payment_owed", balanceCents: 35000 }, "J260176"),
      paymentGateMessage({ ok: false, code: "payment_owed", balanceCents: null }, null),
      paymentGateMessage({ ok: false, code: "payment_unknown" }, null),
    ];
    expect(messages[0]).toContain("$350.00");
    expect(messages[1]).toContain("money still owed on this job");
    expect(messages.join(" ")).not.toMatch(/[—–]/);
  });
});
