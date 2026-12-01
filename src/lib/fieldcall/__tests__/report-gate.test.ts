import { describe, expect, it, vi } from "vitest";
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
});
