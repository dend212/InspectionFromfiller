import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { FieldcallError } from "../errors";
import { clampReportFilename, clampSentByName, syncReportToFieldcall } from "../report-sync";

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
  it("persists an internal failure when loading throws", async () => {
    const deps = setup();
    deps.load.mockRejectedValue(new Error("private failure"));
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
    ).toEqual({ status: "failed", error: "internal" });
    expect(deps.persist).toHaveBeenCalledOnce();
  });
  it.each([
    [new FieldcallError("auth_failed", 401), "auth_failed"],
    [new FieldcallError("not_found", 404), "not_found"],
    [new FieldcallError("rejected", 422, undefined, "hash_mismatch"), "rejected:hash_mismatch"],
    [new FieldcallError("not_ready", 409, undefined, "job_cancelled"), "not_ready:job_cancelled"],
  ])("stops on a final FieldCall error", async (error, code) => {
    const deps = setup();
    deps.put.mockRejectedValue(error);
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
    ).toEqual({ status: "failed", error: code });
    expect(deps.put).toHaveBeenCalledTimes(1);
  });
  it("persists too-large, storage and exhausted retry outcomes", async () => {
    const large = setup();
    large.put.mockResolvedValue({
      pdf: "too_large",
      reportSentAt: "2026-01-01T00:00:00Z",
      alreadySent: false,
    });
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: 100000,
        },
        large,
      ),
    ).toEqual({ status: "done", error: "pdf_too_large" });
    const storage = setup();
    storage.sign.mockRejectedValue(new Error("private"));
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: 100000,
        },
        storage,
      ),
    ).toEqual({ status: "failed", error: "storage_error" });
    const down = setup();
    down.put.mockRejectedValue(new FieldcallError("unavailable", 502));
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: 100000,
        },
        down,
      ),
    ).toEqual({ status: "failed", error: "unavailable" });
    expect(down.put).toHaveBeenCalledTimes(3);
  });
  it("sends exact bytes, clamps metadata and signs for every attempt", async () => {
    const deps = setup();
    const name = "x".repeat(300);
    const outcome = await syncReportToFieldcall(
      { inspectionId: id, sentByName: name, expectedCompletedAt: completedAt, deadline: 100000 },
      deps,
    );
    expect(outcome?.status).toBe("done");
    expect(deps.put.mock.calls[0][1]).toMatchObject({
      inspectionId: id,
      sentByName: "x".repeat(120),
      pdf: {
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.byteLength,
      },
    });
    expect(clampSentByName("  \u0007 ")).toBe("an office user");
    const filename = clampReportFilename("a".repeat(250), completedAt);
    expect(filename.length).toBeLessThanOrEqual(180);
    expect(filename).toMatch(/_ADEQ_\d{4}-\d{2}-\d{2}\.pdf$/);
  });
  it("does not download a changed finalization or sync an unlinked inspection", async () => {
    const changed = setup();
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: new Date("2025-01-01"),
          deadline: 100000,
        },
        changed,
      ),
    ).toEqual({ status: "failed", error: "pdf_changed" });
    expect(changed.download).not.toHaveBeenCalled();
    const unlinked = setup();
    unlinked.load.mockResolvedValue({ ...row, fcpJobId: null });
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: 100000,
        },
        unlinked,
      ),
    ).toBeNull();
    expect(unlinked.persist).not.toHaveBeenCalled();
  });
  it("does not hang indefinitely if storage signing stalls", async () => {
    vi.useFakeTimers();
    try {
      const deps = setup();
      deps.now = Date.now;
      deps.sign.mockImplementation(() => new Promise(() => {}));
      const promise = syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: Date.now() + 10000,
        },
        deps,
      );
      await vi.advanceTimersByTimeAsync(10000);
      expect(await promise).toEqual({ status: "failed", error: "storage_error" });
      expect(deps.put).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("allows repeated sends and does not log private report fields", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    const deps = setup();
    deps.sign.mockResolvedValue("https://example.test/?token=private");
    const input = {
      inspectionId: id,
      sentByName: "Private Name",
      expectedCompletedAt: completedAt,
      deadline: 100000,
    };
    try {
      expect((await syncReportToFieldcall(input, deps))?.status).toBe("done");
      expect((await syncReportToFieldcall(input, deps))?.status).toBe("done");
      expect(deps.put).toHaveBeenCalledTimes(2);
      const logs = JSON.stringify(spy.mock.calls);
      expect(logs).not.toContain("token=");
      expect(logs).not.toContain("Private Name");
      expect(logs).not.toContain(createHash("sha256").update(bytes).digest("hex"));
      expect(logs).not.toContain(".pdf");
    } finally {
      spy.mockRestore();
    }
  });
  it("uses new bytes after a new finalization and send", async () => {
    const deps = setup();
    const edited = new TextEncoder().encode("%PDF-edited");
    await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: completedAt,
        deadline: 100000,
      },
      deps,
    );
    deps.download.mockResolvedValue(edited);
    const updated = new Date("2026-02-01T00:00:00Z");
    deps.load.mockResolvedValue({ ...row, completedAt: updated });
    await syncReportToFieldcall(
      { inspectionId: id, sentByName: "Office", expectedCompletedAt: updated, deadline: 100000 },
      deps,
    );
    expect(deps.put.mock.calls[1][1].pdf.sha256).toBe(
      createHash("sha256").update(edited).digest("hex"),
    );
    expect(deps.put.mock.calls[1][1].pdf.sha256).not.toBe(deps.put.mock.calls[0][1].pdf.sha256);
  });
  it("sends only to the linked FieldCall job", async () => {
    const deps = setup();
    const linkedJob = "22222222-2222-4222-8222-222222222222";
    deps.load.mockResolvedValue({ ...row, fcpJobId: linkedJob });
    await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: completedAt,
        deadline: 100000,
      },
      deps,
    );
    expect(deps.put.mock.calls[0][0]).toBe(linkedJob);
    expect(deps.put.mock.calls[0][1].inspectionId).toBe(id);
  });
  it("leaves time to persist when a PUT stalls near the deadline", async () => {
    vi.useFakeTimers();
    try {
      const deps = setup();
      deps.now = Date.now;
      deps.put.mockImplementation(() => new Promise(() => {}));
      const promise = syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: Date.now() + 20000,
        },
        deps,
      );
      await vi.advanceTimersByTimeAsync(20000);
      expect(await promise).toEqual({ status: "failed", error: "unavailable" });
      expect(deps.put).toHaveBeenCalledTimes(1);
      expect(deps.put.mock.calls[0][2].timeoutMs).toBeLessThanOrEqual(20000);
      expect(deps.persist).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it("reports the real size for a PDF above the storage limit", async () => {
    const deps = setup();
    deps.download.mockResolvedValue(new Uint8Array(40 * 1024 * 1024));
    await syncReportToFieldcall(
      {
        inspectionId: id,
        sentByName: "Office",
        expectedCompletedAt: completedAt,
        deadline: 100000,
      },
      deps,
    );
    expect(deps.put.mock.calls[0][1].pdf.sizeBytes).toBe(41943040);
  });
  it("mints a fresh 600-second signed URL on each real storage signing attempt", async () => {
    const signed = vi
      .fn()
      .mockResolvedValueOnce({ data: { signedUrl: "first" }, error: null })
      .mockResolvedValueOnce({ data: { signedUrl: "second" }, error: null });
    vi.mocked(createAdminClient).mockReturnValue({
      storage: { from: () => ({ createSignedUrl: signed }) },
    } as unknown as ReturnType<typeof createAdminClient>);
    const deps = setup();
    deps.put.mockRejectedValueOnce(new FieldcallError("unavailable", 502));
    const { sign: _sign, ...otherDeps } = deps;
    expect(
      (
        await syncReportToFieldcall(
          {
            inspectionId: id,
            sentByName: "Office",
            expectedCompletedAt: completedAt,
            deadline: 100000,
          },
          otherDeps,
        )
      )?.status,
    ).toBe("done");
    expect(signed).toHaveBeenCalledTimes(2);
    expect(signed).toHaveBeenCalledWith(row.finalizedPdfPath, 600);
    expect(deps.put.mock.calls[0][1].pdf.url).not.toBe(deps.put.mock.calls[1][1].pdf.url);
  });
  it("persists success when the sync budget has just elapsed", async () => {
    const deps = setup();
    let now = 0;
    deps.now = () => now;
    deps.put.mockImplementation(async () => {
      now = 100000;
      return { pdf: "stored", alreadySent: false, reportSentAt: "2026-01-01T00:00:00Z" };
    });
    expect(
      await syncReportToFieldcall(
        {
          inspectionId: id,
          sentByName: "Office",
          expectedCompletedAt: completedAt,
          deadline: 120000,
        },
        deps,
      ),
    ).toEqual({ status: "done", error: null });
    expect(deps.persist).toHaveBeenCalledOnce();
  });
  it("reports an interrupted retry wait as unavailable", async () => {
    const deps = setup();
    deps.put.mockRejectedValue(new FieldcallError("unavailable", 502));
    deps.sleep.mockRejectedValue(new FieldcallError("unavailable"));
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
    ).toEqual({ status: "failed", error: "unavailable" });
  });
  it("returns superseded when the guarded write skips an older version", async () => {
    const deps = setup();
    deps.persist.mockResolvedValue(false);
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
    ).toEqual({ status: "superseded", error: null });
  });
  it("persists missing-path and download failures without attempting PUT", async () => {
    const missing = setup();
    missing.load.mockResolvedValue({ ...row, finalizedPdfPath: null });
    const input = {
      inspectionId: id,
      sentByName: "Office",
      expectedCompletedAt: completedAt,
      deadline: 100000,
    };
    expect(await syncReportToFieldcall(input, missing)).toEqual({
      status: "failed",
      error: "no_pdf",
    });
    expect(missing.put).not.toHaveBeenCalled();
    const unavailable = setup();
    unavailable.download.mockRejectedValue(new Error("private"));
    expect(await syncReportToFieldcall(input, unavailable)).toEqual({
      status: "failed",
      error: "pdf_unavailable",
    });
    expect(unavailable.put).not.toHaveBeenCalled();
  });
  it("clamps blank names and filenames before sending", async () => {
    const deps = setup();
    deps.load.mockResolvedValue({ ...row, facilityAddress: "a".repeat(250) });
    await syncReportToFieldcall(
      { inspectionId: id, sentByName: "", expectedCompletedAt: completedAt, deadline: 100000 },
      deps,
    );
    expect(deps.put.mock.calls[0][1].sentByName).toBe("an office user");
    expect(deps.put.mock.calls[0][1].pdf.filename.length).toBeLessThanOrEqual(180);
  });
  it("keeps private fields out of all sync failure logs", async () => {
    const spies = [
      vi.spyOn(console, "info").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
    const input = {
      inspectionId: id,
      sentByName: "private_recipient_marker",
      expectedCompletedAt: completedAt,
      deadline: 100000,
    };
    try {
      for (const code of [
        "auth_failed",
        "not_found",
        "not_ready",
        "rejected",
        "rate_limited",
        "unavailable",
      ] as const) {
        const deps = setup();
        deps.sign.mockResolvedValue("https://example.test/private-signed-marker");
        deps.put.mockRejectedValue(new FieldcallError(code));
        await syncReportToFieldcall(input, deps);
      }
      const deps = setup();
      deps.sign.mockRejectedValue(new Error("private_recipient_marker"));
      await syncReportToFieldcall(input, deps);
      const lines = JSON.stringify(spies.map((spy) => spy.mock.calls));
      for (const value of [
        "private_recipient_marker",
        "private-signed-marker",
        createHash("sha256").update(bytes).digest("hex"),
        ".pdf",
      ])
        expect(lines).not.toContain(value);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
  it("classifies an unexpected retry-wait exception as internal", async () => {
    const deps = setup();
    deps.put.mockRejectedValue(new FieldcallError("unavailable", 502));
    deps.sleep.mockRejectedValue(new Error("private"));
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
    ).toEqual({ status: "failed", error: "internal" });
  });
});
