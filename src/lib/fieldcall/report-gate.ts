import "server-only";
import { getFieldcallReportStatus } from "./client";

export type PaymentGate =
  | { ok: true }
  | { ok: false; code: "payment_owed"; balanceCents: number | null }
  | { ok: false; code: "no_invoice" }
  | { ok: false; code: "payment_unknown" };

export async function checkReportPayment(
  fcpJobId: string,
  deps = { getFieldcallReportStatus },
): Promise<PaymentGate> {
  try {
    const report = await deps.getFieldcallReportStatus(fcpJobId);
    if (report.holdUntilPaid && report.payment === "owed")
      return { ok: false, code: "payment_owed", balanceCents: report.balanceCents };
    if (report.holdUntilPaid && report.payment === "no_invoice")
      return { ok: false, code: "no_invoice" };
    return { ok: true };
  } catch {
    return { ok: false, code: "payment_unknown" };
  }
}

export function paymentGateMessage(
  gate: Exclude<PaymentGate, { ok: true }>,
  fcpJobNumber: string | null,
): string {
  const job = fcpJobNumber ?? "this job";
  if (gate.code === "payment_unknown") return "Couldn't check payment in FieldCall.";
  if (gate.code === "no_invoice") return `There's no invoice in FieldCall for ${job} yet.`;
  const amount = gate.balanceCents === null ? "money" : `$${(gate.balanceCents / 100).toFixed(2)}`;
  return `FieldCall shows ${amount} still owed on ${job}. ADEQ reports are held until paid.`;
}
