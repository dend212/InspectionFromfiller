"use client";

import { AlertTriangle, CloudDownload, Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  MATCH_CHECK_FAILED,
  PossibleDuplicateNotice,
} from "@/components/inspection/possible-duplicate-warning";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatPickerDate } from "@/lib/fieldcall/dates";
import {
  FIELDCALL_ERROR_TEXT,
  IMPORT_FAILED_TEXT,
  ROLE_FORBIDDEN_TEXT,
  SESSION_EXPIRED_TEXT,
} from "@/lib/fieldcall/error-copy";
import { inspectionPath } from "@/lib/inspection-path";
import type {
  FieldcallErrorBody,
  FieldcallImporterRole,
  FieldcallImportResponse,
  FieldcallJobRow,
  FieldcallJobsResponse,
} from "@/types/fieldcall-import";

export const PREFILL_SKIPPED_TOAST =
  "Imported from FieldCall. The street address couldn't be read, so the records lookup didn't start. Enter an APN on the next screen.";
export const PREFILL_FAILED_TOAST =
  "Imported from FieldCall. The records lookup couldn't start; use Find records.";

const STATUS_LABELS: Record<string, string> = {
  pending_approval: "Pending approval",
  complete: "Complete",
  invoiced: "Invoiced",
};

const KEY_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Message for a failed request: the server's own sentence when it sent a code, else by HTTP status */
function errorMessage(
  status: number,
  body: Partial<FieldcallErrorBody> | null,
  fallback: string,
): string {
  if (body?.code) {
    return (FIELDCALL_ERROR_TEXT as Record<string, string>)[body.code] ?? (body.error || fallback);
  }
  if (status === 401) return SESSION_EXPIRED_TEXT;
  if (status === 403) return ROLE_FORBIDDEN_TEXT;
  return body?.error || fallback;
}

function firstLine(job: FieldcallJobRow): string {
  return [
    job.jobNumber ?? "No number",
    [job.street, job.city].filter(Boolean).join(", "),
    formatPickerDate(job.inspectionDate),
    job.techShortNames.join(", "),
    STATUS_LABELS[job.status] ?? job.status,
  ]
    .filter(Boolean)
    .join(" · ");
}

function OnSiteStatus({ job }: { job: FieldcallJobRow }) {
  const { checklist, requiredDone, requiredTotal, photos, finishedWithOverride } = job.onSite;
  if (checklist === "legacy") {
    return (
      <p className="text-xs text-muted-foreground">Old checklist: address and old answers only</p>
    );
  }
  if (checklist === "none") return <p className="text-xs text-muted-foreground">No checklist</p>;
  if (finishedWithOverride) {
    return (
      <p className="text-xs text-amber-700">
        On site: {requiredDone}/{requiredTotal} · finished with override
      </p>
    );
  }
  const complete = requiredDone >= requiredTotal;
  return (
    <p className={complete ? "text-xs text-muted-foreground" : "text-xs text-amber-700"}>
      On site: {requiredDone}/{requiredTotal}
      {complete ? " ✓" : ""} · {plural(photos, "photo")}
    </p>
  );
}

function PaymentStatus({ job }: { job: FieldcallJobRow }) {
  if (!job.payment || job.payment.status === "clear") return null;
  if (job.payment.status === "no_invoice")
    return <p className="text-xs text-amber-700">No invoice yet</p>;
  const owed =
    job.payment.balanceCents === null ? "" : ` (${USD.format(job.payment.balanceCents / 100)})`;
  return <p className="text-xs text-amber-700">Waiting on payment{owed}</p>;
}

type Panel =
  | { kind: "closed" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: FieldcallJobsResponse };

interface FieldcallImportPickerProps {
  /** The page is creating a blank inspection */
  disabled?: boolean;
  /** true while an import is in flight (the page then disables the other buttons) */
  onBusyChange?: (busy: boolean) => void;
  /** Whether the page offers "Create New Inspection" (office staff cannot create blank ones) */
  showBlankHint?: boolean;
}

/**
 * "Import from FieldCall" on /inspections/new. The list is fetched only when the panel is
 * opened. Every piece of FieldCall text is rendered as React text, never as HTML. The role
 * shown here is only for wording: the server decides what each role may see and import.
 */
export function FieldcallImportPicker({
  disabled = false,
  onBusyChange,
  showBlankHint = true,
}: FieldcallImportPickerProps) {
  const router = useRouter();
  const [panel, setPanel] = useState<Panel>({ kind: "closed" });
  const [importingId, setImportingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [inspectorId, setInspectorId] = useState("");
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const inFlight = useRef(false);
  const locked = disabled || importingId !== null;

  const setImporting = (jobId: string | null): void => {
    setImportingId(jobId);
    onBusyChange?.(jobId !== null);
  };

  async function load(): Promise<void> {
    setConfirmId(null);
    setPanel({ kind: "loading" });
    try {
      const res = await fetch("/api/fieldcall/jobs");
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        setPanel({
          kind: "error",
          message: errorMessage(
            res.status,
            body as Partial<FieldcallErrorBody> | null,
            FIELDCALL_ERROR_TEXT.fieldcall_unavailable,
          ),
        });
        return;
      }
      setPanel({ kind: "ready", data: body as FieldcallJobsResponse });
    } catch {
      setPanel({ kind: "error", message: FIELDCALL_ERROR_TEXT.fieldcall_unavailable });
    }
  }

  function markImportedByOther(jobId: string): void {
    setConfirmId(null);
    setPanel((current) =>
      current.kind === "ready"
        ? {
            ...current,
            data: {
              ...current.data,
              jobs: current.data.jobs.map((j) =>
                j.jobId === jobId ? { ...j, existing: { canOpen: false } } : j,
              ),
            },
          }
        : current,
    );
  }

  function openConfirm(job: FieldcallJobRow, data: FieldcallJobsResponse): void {
    setRowErrors(({ [job.jobId]: _cleared, ...rest }) => rest);
    setInspectorId(data.defaultInspectorId ?? "");
    setConfirmId(job.jobId);
  }

  async function handleImport(job: FieldcallJobRow, role: FieldcallImporterRole): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setRowErrors(({ [job.jobId]: _cleared, ...rest }) => rest);
    setImporting(job.jobId);
    let navigating = false;
    try {
      const res = await fetch("/api/fieldcall/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          role === "field_tech" ? { jobId: job.jobId } : { jobId: job.jobId, inspectorId },
        ),
      });
      const body: unknown = await res.json().catch(() => null);
      if (res.status === 200 || res.status === 201) {
        const result = body as FieldcallImportResponse;
        navigating = true;
        if (result.existing) {
          router.push(inspectionPath(result.inspectionId, result.status, role !== "field_tech"));
          return;
        }
        // Fired just before router.push; the dashboard layout's <Toaster /> survives the navigation
        toast.success(
          `Filled ${result.filled} fields and ${plural(result.photos.copied, "photo")} from FieldCall ${result.jobNumber ?? "job"}.`,
        );
        if (result.photos.failed > 0) {
          toast.warning(
            `${plural(result.photos.failed, "photo")} couldn't be copied; see the note at the top of the form.`,
          );
        }
        if (result.prefill.status === "skipped") toast.warning(PREFILL_SKIPPED_TOAST);
        if (result.prefill.status === "failed") toast.warning(PREFILL_FAILED_TOAST);
        router.push(`/inspections/${result.inspectionId}/edit`);
        return;
      }
      const message = errorMessage(
        res.status,
        body as Partial<FieldcallErrorBody> | null,
        IMPORT_FAILED_TEXT,
      );
      if (res.status === 409) markImportedByOther(job.jobId);
      setRowErrors((prev) => ({ ...prev, [job.jobId]: message }));
      toast.error(message);
    } catch {
      setRowErrors((prev) => ({ ...prev, [job.jobId]: IMPORT_FAILED_TEXT }));
      toast.error(IMPORT_FAILED_TEXT);
    } finally {
      // Stay busy while navigating so nothing else can be started in the meantime
      if (!navigating) {
        inFlight.current = false;
        setImporting(null);
      }
    }
  }

  function renderAction(job: FieldcallJobRow, data: FieldcallJobsResponse) {
    const name = job.jobNumber ?? "without a number";
    const existing = job.existing;
    if (existing === null) {
      return (
        <Button
          type="button"
          size="sm"
          disabled={locked}
          aria-label={`Start import of FieldCall job ${name}, ${job.street}`}
          onClick={() => openConfirm(job, data)}
        >
          Import
        </Button>
      );
    }
    if (existing.canOpen) {
      return (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locked}
          aria-label={`Open the inspection for FieldCall job ${name}`}
          onClick={() =>
            router.push(
              inspectionPath(existing.inspectionId, existing.status, data.role !== "field_tech"),
            )
          }
        >
          {existing.status === "draft" ? "Open existing" : "Report submitted"}
        </Button>
      );
    }
    return (
      <Button type="button" size="sm" variant="outline" disabled>
        Imported by another inspector
      </Button>
    );
  }

  function renderConfirm(job: FieldcallJobRow, data: FieldcallJobsResponse) {
    const name = job.jobNumber ?? "without a number";
    const isTech = data.role === "field_tech";
    const selectId = `fieldcall-inspector-${job.jobId}`;
    const needsChoice = !isTech && inspectorId === "";
    return (
      <div className="w-full space-y-2 rounded-md border bg-muted/40 p-3 text-sm">
        {isTech ? (
          <p>Inspector of record: you</p>
        ) : (
          <div className="flex flex-col gap-1">
            <label htmlFor={selectId} className="font-medium">
              Inspector of record
            </label>
            <select
              id={selectId}
              value={inspectorId}
              disabled={locked}
              onChange={(e) => setInspectorId(e.target.value)}
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            >
              {!data.defaultInspectorId && <option value="">Choose the inspector</option>}
              {(data.inspectors ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fullName}
                </option>
              ))}
            </select>
          </div>
        )}
        <p>
          {job.inspectionDate
            ? `Date of inspection: ${formatPickerDate(job.inspectionDate)}`
            : "Date of inspection: not set in FieldCall; enter it in the form"}
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            disabled={locked || needsChoice}
            aria-label={`Import FieldCall job ${name}, ${job.street}`}
            onClick={() => void handleImport(job, data.role)}
          >
            {importingId === job.jobId ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Importing…
              </>
            ) : (
              "Import"
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => setConfirmId(null)}
          >
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  const listBusy = panel.kind === "loading";

  return (
    <div className="contents">
      <Button
        type="button"
        size="lg"
        variant="outline"
        disabled={locked || listBusy}
        aria-expanded={panel.kind !== "closed"}
        aria-controls="fieldcall-import-panel"
        onClick={() => {
          if (panel.kind === "closed") void load();
          else {
            setConfirmId(null);
            setPanel({ kind: "closed" });
          }
        }}
      >
        <CloudDownload className="size-5" aria-hidden="true" />
        Import from FieldCall
      </Button>

      {panel.kind !== "closed" && (
        <div id="fieldcall-import-panel" className="flex w-full basis-full justify-center">
          <Card className="w-full max-w-xl">
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle className="text-base">
                ADEQ jobs waiting for a report
                {panel.kind === "ready" ? ` (${panel.data.jobs.length})` : ""}
              </CardTitle>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="Refresh FieldCall jobs"
                disabled={locked || listBusy}
                onClick={() => void load()}
              >
                <RefreshCw className="size-4" aria-hidden="true" />
              </Button>
            </CardHeader>
            <CardContent>
              {panel.kind === "loading" && (
                <p
                  aria-live="polite"
                  className="flex items-center gap-2 text-sm text-muted-foreground"
                >
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Loading FieldCall jobs…
                </p>
              )}

              {panel.kind === "error" && (
                <div aria-live="polite" className="space-y-2 text-sm">
                  <p className="text-destructive">{panel.message}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() => void load()}
                  >
                    Retry
                  </Button>
                  {showBlankHint && (
                    <p className="text-muted-foreground">
                      You can still start a blank inspection with Create New Inspection.
                    </p>
                  )}
                </div>
              )}

              {panel.kind === "ready" && panel.data.keyExpiresAt && (
                <p className="mb-2 text-xs text-amber-700">
                  The FieldCall connection key expires on{" "}
                  {Number.isNaN(Date.parse(panel.data.keyExpiresAt))
                    ? "an upcoming date"
                    : KEY_DATE_FORMAT.format(new Date(panel.data.keyExpiresAt))}
                  . An admin should make a new one in FieldCall → Settings → API.
                </p>
              )}

              {panel.kind === "ready" && panel.data.truncated && (
                <p className="mb-2 text-xs text-muted-foreground">
                  Showing the newest {panel.data.jobs.length} jobs. Older ones are not listed.
                </p>
              )}

              {panel.kind === "ready" && panel.data.matchCheckFailed && (
                <p className="mb-2 text-xs text-muted-foreground">{MATCH_CHECK_FAILED}</p>
              )}

              {panel.kind === "ready" && panel.data.jobs.length === 0 && (
                <p aria-live="polite" className="text-sm text-muted-foreground">
                  No finished ADEQ jobs are waiting for a report in FieldCall.
                </p>
              )}

              {panel.kind === "ready" && panel.data.jobs.length > 0 && (
                // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics under list-style:none
                // biome-ignore lint/a11y/useSemanticElements: same element; it already is a <ul>
                <ul role="list" className="max-h-[60vh] divide-y overflow-y-auto">
                  {panel.data.jobs.map((job) => (
                    <li key={job.jobId} className="flex flex-col gap-2 py-3">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 space-y-1">
                          <p className="text-sm font-medium">{firstLine(job)}</p>
                          <OnSiteStatus job={job} />
                          <PaymentStatus job={job} />
                          {job.possibleMatches && (
                            <PossibleDuplicateNotice
                              result={job.possibleMatches}
                              variant="compact"
                            />
                          )}
                          {rowErrors[job.jobId] && (
                            <p
                              role="alert"
                              className="flex items-start gap-1 text-sm text-destructive"
                            >
                              <AlertTriangle
                                className="mt-0.5 size-4 shrink-0"
                                aria-hidden="true"
                              />
                              {rowErrors[job.jobId]}
                            </p>
                          )}
                        </div>
                        {confirmId !== job.jobId && (
                          <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
                            {renderAction(job, panel.data)}
                          </div>
                        )}
                      </div>
                      {confirmId === job.jobId && renderConfirm(job, panel.data)}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
