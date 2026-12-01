import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { FieldcallError } from "../errors";
import { syncReportToFieldcall } from "../report-sync";

const id = "11111111-1111-4111-8111-111111111111";
const completedAt = new Date("2026-01-01T00:00:00Z");
const bytes = new TextEncoder().encode("%PDF-test");
const row = {
  id,
  fcpJobId: id,
  finalizedPdfPath: `reports/${id}/report.pdf`,
  completedAt,
  facilityAddress: "Test",
};
function setup() {
  return {
    load: vi.fn().mockResolvedValue(row),
    download: vi.fn().mockResolvedValue(bytes),
    sign: vi.fn().mockResolvedValue("https://example.test/signed"),
    put: vi.fn().mockResolvedValue({
      pdf: "stored",
      alreadySent: false,
      reportSentAt: "2026-01-01T00:00:00Z",
    }),
    persist: vi.fn().mockResolvedValue(true),
    now: () => 0,
    sleep: vi.fn().mockResolvedValue(undefined),
  };
}
describe("report sync", () => {
  it("binds the PUT to the emailed bytes and current finalized version", async () => {
    const deps = setup();
    const outcome = await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: completedAt,
        expectedSha256: createHash("sha256").update(bytes).digest("hex"),
        deadline: 100000,
      },
      deps,
    );
    expect(outcome).toEqual({ status: "done", error: null });
    expect(deps.put).toHaveBeenCalledOnce();
    expect(deps.persist).toHaveBeenCalledOnce();
  });
  it("refuses changed bytes before signing or PUT", async () => {
    const deps = setup();
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          expectedSha256: "different",
          deadline: 100000,
        },
        deps,
      ),
    ).toEqual({ status: "failed", error: "pdf_changed" });
    expect(deps.sign).not.toHaveBeenCalled();
    expect(deps.put).not.toHaveBeenCalled();
  });
  it("retries transient errors with fresh signatures and observes its deadline", async () => {
    const deps = setup();
    deps.sign.mockResolvedValueOnce("first").mockResolvedValueOnce("second");
    deps.put.mockRejectedValueOnce(new FieldcallError("unavailable", 502));
    const outcome = await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: completedAt,
        deadline: 100000,
      },
      deps,
    );
    expect(outcome?.status).toBe("done");
    expect(deps.sign).toHaveBeenCalledTimes(2);
    expect(deps.sleep).toHaveBeenCalledWith(2000);
    const expired = setup();
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: 3000,
        },
        expired,
      ),
    ).toEqual({ status: "failed", error: "unavailable" });
    expect(expired.put).not.toHaveBeenCalled();
  });
  it("rejects a changed version during download", async () => {
    const deps = setup();
    deps.load.mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, finalizedPdfPath: null });
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: 100000,
        },
        deps,
      ),
    ).toEqual({ status: "failed", error: "pdf_changed" });
    expect(deps.put).not.toHaveBeenCalled();
  });
});
