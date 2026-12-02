import "server-only";
import { createHash } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { inspections } from "@/lib/db/schema";
import { buildDownloadFilename } from "@/lib/storage/pdf-storage";
import { createAdminClient } from "@/lib/supabase/admin";
import { isRetryableFieldcallError, putFieldcallReport } from "./client";
import { FieldcallError } from "./errors";
import type { FcpReportPutBody, FcpReportPutResult } from "./schema";

export const SYNC_BUDGET_MS = 100_000;
export const ATTEMPT_WAITS_MS = [0, 2_000, 5_000];
export const PUT_TIMEOUT_MS = 60_000;
export const MIN_ATTEMPT_MS = 5_000;
export const SIGNED_URL_TTL_S = 600;
export type SyncOutcome = { status: "done" | "failed"; error: string | null };
export type SyncInput = {
  inspectionId: string;
  sentByName: string;
  deadline: number;
  expectedCompletedAt: Date | null;
  expectedSha256?: string;
};
type Row = {
  id: string;
  fcpJobId: string | null;
  finalizedPdfPath: string | null;
  completedAt: Date | null;
  facilityAddress: string | null;
};
type SyncDeps = {
  load: (id: string) => Promise<Row | undefined>;
  download: (path: string) => Promise<Uint8Array>;
  sign: (path: string) => Promise<string>;
  put: (
    id: string,
    body: FcpReportPutBody,
    opts: { timeoutMs: number },
  ) => Promise<FcpReportPutResult>;
  persist: (id: string, expected: Date | null, outcome: SyncOutcome) => Promise<boolean>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};
const defaults: SyncDeps = {
  load: async (id) =>
    (
      await db
        .select({
          id: inspections.id,
          fcpJobId: inspections.fcpJobId,
          finalizedPdfPath: inspections.finalizedPdfPath,
          completedAt: inspections.completedAt,
          facilityAddress: inspections.facilityAddress,
        })
        .from(inspections)
        .where(eq(inspections.id, id))
        .limit(1)
    )[0],
  download: async (path) => {
    const { data, error } = await createAdminClient()
      .storage.from("inspection-media")
      .download(path);
    if (error || !data) throw new Error("download failed");
    return new Uint8Array(await data.arrayBuffer());
  },
  sign: async (path) => {
    const { data, error } = await createAdminClient()
      .storage.from("inspection-media")
      .createSignedUrl(path, SIGNED_URL_TTL_S);
    if (error || !data?.signedUrl) throw new Error("sign failed");
    return data.signedUrl;
  },
  put: putFieldcallReport,
  persist: async (id, expected, outcome) =>
    (
      await db
        .update(inspections)
        .set({
          fcpReportSyncStatus: outcome.status,
          fcpReportSyncError: outcome.error,
          fcpReportSyncUpdatedAt: new Date(),
        })
        .where(
          and(
            eq(inspections.id, id),
            ...(outcome.status === "failed"
              ? [sql`${inspections.fcpReportSyncStatus} IS DISTINCT FROM 'done'`]
              : []),
            sql`${inspections.completedAt} IS NOT DISTINCT FROM ${sql.param(expected, inspections.completedAt)}`,
          ),
        )
        .returning({ id: inspections.id })
    ).length > 0,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
export async function markReportSyncPending(
  id: string,
  expectedCompletedAt: Date | null,
): Promise<void> {
  await db
    .update(inspections)
    .set({
      fcpReportSyncStatus: "pending",
      fcpReportSyncError: null,
      fcpReportSyncUpdatedAt: new Date(),
    })
    .where(
      and(
        eq(inspections.id, id),
        isNotNull(inspections.fcpJobId),
        sql`${inspections.fcpReportSyncStatus} IS DISTINCT FROM 'done'`,
        isNotNull(inspections.finalizedPdfPath),
        sql`${inspections.completedAt} IS NOT DISTINCT FROM ${sql.param(expectedCompletedAt, inspections.completedAt)}`,
      ),
    );
}
export async function clearReportSync(id: string): Promise<void> {
  await db
    .update(inspections)
    .set({ fcpReportSyncStatus: null, fcpReportSyncError: null, fcpReportSyncUpdatedAt: null })
    .where(eq(inspections.id, id));
}
export const clampSentByName = (raw: string | null | undefined): string =>
  raw
    // biome-ignore lint/suspicious/noControlCharactersInRegex: untrusted profile names may contain controls
    ?.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "an office user";
export const clampReportFilename = (address: string | null, completedAt: Date | null): string => {
  const filename = buildDownloadFilename(address, completedAt);
  const suffix = filename.slice(filename.lastIndexOf("_ADEQ_"));
  const prefix = filename.slice(0, filename.lastIndexOf("_ADEQ_")) || "inspection-report";
  return `${prefix.slice(0, 180 - suffix.length)}${suffix}`;
};
const sameDate = (a: Date | null, b: Date | null) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);
export async function syncReportToFieldcall(
  input: SyncInput,
  overrides: Partial<SyncDeps> = {},
): Promise<SyncOutcome | { status: "superseded" | "unrecorded"; error: null } | null> {
  const d = { ...defaults, ...overrides };
  const end = Math.min(input.deadline, d.now() + SYNC_BUDGET_MS);
  // Leave a small window for the guarded status write after a stalled dependency.
  const bounded = async <T>(
    work: () => Promise<T>,
    reserveMs = 1_000,
    deadline = end,
  ): Promise<T> => {
    const remaining = deadline - d.now() - reserveMs;
    if (remaining <= 0) throw new FieldcallError("unavailable");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new FieldcallError("unavailable")), remaining);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const finish = async (outcome: SyncOutcome) => {
    try {
      if (
        !(await bounded(
          () => d.persist(input.inspectionId, input.expectedCompletedAt, outcome),
          0,
          input.deadline,
        ))
      ) {
        console.info(`[fieldcall-report] inspection=${input.inspectionId} result=superseded`);
        return { status: "superseded" as const, error: null };
      }
    } catch {
      console.error("[fieldcall-report] status persistence failed");
      return { status: "unrecorded" as const, error: null };
    }
    return outcome;
  };
  const fail = (error: string) => finish({ status: "failed", error });
  try {
    const row = await bounded(() => d.load(input.inspectionId));
    if (!row?.fcpJobId) return null;
    if (row.finalizedPdfPath !== `reports/${input.inspectionId}/report.pdf`) return fail("no_pdf");
    if (!sameDate(row.completedAt, input.expectedCompletedAt)) return fail("pdf_changed");
    let bytes: Uint8Array;
    try {
      bytes = await bounded(() => d.download(row.finalizedPdfPath!));
    } catch {
      return fail("pdf_unavailable");
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (input.expectedSha256 && input.expectedSha256 !== sha256) return fail("pdf_changed");
    const current = await bounded(() => d.load(input.inspectionId));
    if (
      !current ||
      current.finalizedPdfPath !== row.finalizedPdfPath ||
      !sameDate(current.completedAt, row.completedAt)
    )
      return fail("pdf_changed");
    let reason = "unavailable";
    for (const [index, wait] of ATTEMPT_WAITS_MS.entries()) {
      if (d.now() + wait + MIN_ATTEMPT_MS > end) break;
      if (wait) {
        try {
          await bounded(() => d.sleep(wait));
        } catch (error) {
          return fail(
            error instanceof FieldcallError && error.code === "unavailable"
              ? "unavailable"
              : "internal",
          );
        }
      }
      let url: string;
      try {
        url = await bounded(() => d.sign(row.finalizedPdfPath!));
      } catch {
        reason = "storage_error";
        console.info(
          `[fieldcall-report] inspection=${input.inspectionId} attempt=${index + 1} result=storage_error http=-`,
        );
        continue;
      }
      if (d.now() + MIN_ATTEMPT_MS > end) break;
      try {
        const result = await bounded(() =>
          d.put(
            row.fcpJobId!,
            {
              inspectionId: input.inspectionId,
              sentByName: clampSentByName(input.sentByName),
              pdf: {
                url,
                sha256,
                sizeBytes: bytes.byteLength,
                filename: clampReportFilename(row.facilityAddress, row.completedAt),
              },
            },
            { timeoutMs: Math.min(PUT_TIMEOUT_MS, Math.max(1, end - d.now() - 1_000)) },
          ),
        );
        console.info(
          `[fieldcall-report] inspection=${input.inspectionId} attempt=${index + 1} result=ok http=200`,
        );
        return finish({
          status: "done",
          error: result.pdf === "too_large" ? "pdf_too_large" : null,
        });
      } catch (err) {
        reason =
          err instanceof FieldcallError
            ? `${err.code}${(err.code === "not_ready" || err.code === "rejected") && err.fcpCode ? `:${err.fcpCode}` : ""}`
            : "internal";
        console.info(
          `[fieldcall-report] inspection=${input.inspectionId} attempt=${index + 1} result=${reason} http=${err instanceof FieldcallError ? (err.status ?? "-") : "-"}`,
        );
        if (!isRetryableFieldcallError(err)) break;
      }
    }
    return fail(reason);
  } catch {
    return fail("internal");
  }
}

/**
 * Raw `db.execute` rows carry timestamps as strings. `timestamp without time zone` has no offset and is
 * UTC wall-clock time (how Drizzle writes it); `timestamp with time zone` already ends in an offset such
 * as "+00". Production's inspection_emails.sent_at is the second kind, so an offset must not be appended twice.
 */
export const parseDbTimestamp = (value: string | Date | null): Date | null => {
  if (typeof value !== "string") return value;
  const text = value.trim().replace(" ", "T");
  if (/Z$/i.test(text)) return new Date(text);
  const offset = text.match(/([+-]\d{2})(?::?(\d{2}))?$/);
  return offset && text.includes("T") && text.lastIndexOf(offset[0]) > text.indexOf("T")
    ? new Date(`${text.slice(0, -offset[0].length)}${offset[1]}:${offset[2] ?? "00"}`)
    : new Date(`${text}+00:00`);
};

/** The latest email on or after the current finalization, including its sender. */
export async function loadReportSyncTarget(id: string) {
  const rows = await db.execute<{
    id: string;
    fcp_job_id: string | null;
    finalized_pdf_path: string | null;
    completed_at: string | Date | null;
    sent_at: string | Date | null;
    sent_by_name: string | null;
  }>(sql`SELECT i.id, i.fcp_job_id, i.finalized_pdf_path, i.completed_at,
      e.sent_at, p.full_name AS sent_by_name
    FROM inspections i
    LEFT JOIN LATERAL (
      SELECT sent_at, sent_by FROM inspection_emails
      WHERE inspection_id = i.id AND sent_at >= i.completed_at
      ORDER BY sent_at DESC LIMIT 1
    ) e ON true
    LEFT JOIN profiles p ON p.id = e.sent_by
    WHERE i.id = ${id} LIMIT 1`);
  const row = rows[0];
  if (!row) return null;
  const timestamp = parseDbTimestamp;
  return {
    id: row.id,
    fcpJobId: row.fcp_job_id,
    finalizedPdfPath: row.finalized_pdf_path,
    completedAt: timestamp(row.completed_at),
    sentAt: timestamp(row.sent_at),
    sentByName: row.sent_by_name,
  };
}
