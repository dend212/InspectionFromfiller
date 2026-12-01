import "server-only";
import { type FieldcallConfig, getFieldcallConfig } from "./config";
import { REPORT_PATH_TEMPLATE } from "./contract";
import { effectiveSince } from "./dates";
import { FCP_ERROR_CODES, FieldcallError } from "./errors";
import { isUuid } from "./ids";
import {
  type FcpList,
  type FcpReportPutBody,
  type FcpReportPutResult,
  type FcpReportStatus,
  type FieldcallPayloadResult,
  parseFieldcallList,
  parseFieldcallPayload,
  parseFieldcallReportPut,
  parseFieldcallReportStatus,
} from "./schema";

/**
 * GET-only FieldCall Pro client. The key is read only in config.ts, sent only as the Bearer
 * header, and never logged. Logs carry a path template, a status and a retry note; never an id,
 * a query, a body, a header or a schema detail.
 */
export const FIELDCALL_USER_AGENT = "SewerTime-InspectionFormFiller/1.0";
export const FIELDCALL_REQUEST_TIMEOUT_MS = 15_000;
/** One deadline for a whole call: every attempt, every wait and every body read together */
export const FIELDCALL_OVERALL_DEADLINE_MS = 20_000;
/** Largest response body we will read; the real payloads are far smaller */
export const FIELDCALL_MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Cap on the total time spent waiting between retries, so an interactive request never hangs */
export const FIELDCALL_MAX_RETRY_WAIT_MS = 6_000;
export const LIST_PATH = "/api/integrations/iff/v1/adeq-jobs";
export const PAYLOAD_PATH_TEMPLATE = "/api/integrations/iff/v1/adeq-jobs/:id";
const RATE_LIMIT_WAITS_MS = [1_000, 2_000];
const RETRY_AFTER_CAP_S = 5;
const TRANSIENT_RETRY_WAIT_MS = 1_000;

export interface FieldcallRaw {
  data: unknown;
  keyExpiresAt: string | null;
}

type Target =
  | { kind: "list"; since: string; limit: number }
  | { kind: "payload" | "report"; jobId: string };

function combineSignals(
  signals: Array<AbortSignal | undefined>,
  timeoutMs: number,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const abort = (reason: unknown): void => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  for (const input of signals) {
    if (!input) continue;
    if (input.aborted) {
      abort(input.reason);
      continue;
    }
    const onAbort = (): void => abort(input.reason);
    input.addEventListener("abort", onAbort, { once: true });
    cleanups.push(() => input.removeEventListener("abort", onAbort));
  }
  // setTimeout (not AbortSignal.timeout) so vitest fake timers drive it
  const timer = setTimeout(() => abort(new DOMException("Timed out", "TimeoutError")), timeoutMs);
  cleanups.push(() => clearTimeout(timer));
  return {
    signal: controller.signal,
    dispose: () => {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new FieldcallError("unavailable"));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new FieldcallError("unavailable"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

type Attempt =
  | { kind: "ok"; data: unknown; keyExpiresAt: string | null }
  | { kind: "rate_limited"; status: number; retryAfterMs?: number }
  | { kind: "transient"; status?: number; badBody?: boolean }
  | { kind: "too_big" };

const isJsonContentType = (value: string | null): boolean => {
  const type = (value ?? "").split(";")[0].trim().toLowerCase();
  return type === "application/json" || type.endsWith("+json");
};

/**
 * Reads the body with a hard byte cap. Gives up (and cancels the stream) when the cap is passed or the
 * signal fires, so a slow or endless body can never hold the call open.
 */
export async function readBodyCapped(
  res: Response,
  signal: AbortSignal,
  cap: number,
): Promise<{ text: string } | "too_big"> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    await res.body?.cancel().catch(() => undefined);
    return "too_big";
  }
  const reader = res.body?.getReader();
  if (!reader) return { text: "" };
  const chunks: Uint8Array[] = [];
  let total = 0;
  // One listener for the whole read: it cancels the stream and rejects the pending read
  let rejectOnAbort: (err: Error) => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    rejectOnAbort = reject;
  });
  aborted.catch(() => undefined); // never an unhandled rejection when nothing is waiting
  const onAbort = (): void => {
    rejectOnAbort(new Error("aborted"));
    reader.cancel().catch(() => undefined);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      total += next.value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => undefined);
        return "too_big";
      }
      chunks.push(next.value);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return { text: new TextDecoder().decode(all) };
}

function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds, RETRY_AFTER_CAP_S) * 1000;
}

/** The `error` value of a 4xx body, only when it is one of the contract's known codes. */
async function knownErrorCode(res: Response, signal: AbortSignal): Promise<string> {
  try {
    const read = await readBodyCapped(res, signal, 64 * 1024);
    if (read === "too_big") return "-";
    const body = JSON.parse(read.text) as { error?: unknown };
    const code = body?.error;
    return typeof code === "string" && (FCP_ERROR_CODES as readonly string[]).includes(code)
      ? code
      : "-";
  } catch {
    return "-";
  }
}

async function attemptOnce(
  url: string,
  key: string,
  signal: AbortSignal,
  label: string,
  init: { method: "GET" | "PUT"; body?: string } = { method: "GET" },
): Promise<Attempt> {
  let res: Response;
  try {
    const fetchPromise = fetch(url, {
      method: init.method,
      body: init.body,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(init.method === "PUT" ? { "Content-Type": "application/json" } : {}),
        "User-Agent": FIELDCALL_USER_AGENT,
      },
      redirect: "error",
      cache: "no-store",
      signal,
    });
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error("aborted"));
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      res = await Promise.race([fetchPromise, aborted]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  } catch {
    return { kind: "transient" }; // network error, redirect refused, or the 15 s timeout
  }
  if (res.status >= 200 && res.status < 300) {
    if (!isJsonContentType(res.headers.get("content-type"))) {
      await res.body?.cancel().catch(() => undefined);
      return { kind: "transient", status: res.status, badBody: true };
    }
    let data: unknown;
    try {
      const body = await readBodyCapped(res, signal, FIELDCALL_MAX_BODY_BYTES);
      if (body === "too_big") return { kind: "too_big" };
      data = JSON.parse(body.text);
    } catch (err) {
      // a body that stopped because the signal fired is a timeout (transient); anything else is bad JSON
      if (signal.aborted) return { kind: "transient" };
      return { kind: "transient", status: res.status, badBody: true };
    }
    const expires = res.headers.get("x-key-expires-at");
    return {
      kind: "ok",
      data,
      keyExpiresAt: expires && !Number.isNaN(Date.parse(expires)) ? expires : null,
    };
  }
  if (res.status === 429) {
    return {
      kind: "rate_limited",
      status: 429,
      retryAfterMs: retryAfterMs(res.headers.get("retry-after")),
    };
  }
  if (res.status >= 500) return { kind: "transient", status: res.status };

  const known: Record<
    number,
    "auth_failed" | "not_found" | "not_ready" | "bad_response" | "rejected"
  > = {
    400: "bad_response",
    401: "auth_failed",
    403: "auth_failed",
    404: "not_found",
    409: "not_ready",
    422: "rejected",
  };
  const code = known[res.status];
  let fcpCode = "-";
  if (res.status >= 400 && res.status < 500) {
    fcpCode = await knownErrorCode(res, signal);
    console.warn(`[fieldcall] ${label} → ${res.status} code=${fcpCode}`);
  }
  throw new FieldcallError(code ?? "unavailable", res.status, undefined, fcpCode);
}

/**
 * GET only. Retries: 429 → 1 s then 2 s (or Retry-After, capped at 5 s); 5xx / network / timeout /
 * non-JSON 200 → one retry after 1 s; total waiting ≤ 6 s. `jobId`, when given, must be a uuid
 * (otherwise FieldcallError("not_found") and no request).
 */
export async function fieldcallGet(
  target: Target,
  opts: { signal?: AbortSignal; config?: FieldcallConfig; deadlineMs?: number } = {},
): Promise<FieldcallRaw> {
  const config = opts.config ?? getFieldcallConfig();
  if (!config) throw new FieldcallError("not_configured");

  let url: string;
  let label: string;
  if (target.kind === "list") {
    const qs = new URLSearchParams({ since: target.since, limit: String(target.limit) });
    url = `${config.base}${LIST_PATH}?${qs.toString()}`;
    label = `GET ${LIST_PATH}`;
  } else {
    if (!isUuid(target.jobId)) throw new FieldcallError("not_found");
    url = `${config.base}${LIST_PATH}/${target.jobId}${target.kind === "report" ? "/report" : ""}`;
    label = `GET ${target.kind === "report" ? REPORT_PATH_TEMPLATE : PAYLOAD_PATH_TEMPLATE}`;
  }

  // One clock for the whole call (attempts, waits and body reads); the caller's signal is folded in
  const overall = combineSignals([opts.signal], opts.deadlineMs ?? FIELDCALL_OVERALL_DEADLINE_MS);
  try {
    return await runWithRetries(url, label, config.key, overall.signal);
  } finally {
    overall.dispose();
  }
}

async function runWithRetries(
  url: string,
  label: string,
  key: string,
  callSignal: AbortSignal,
): Promise<FieldcallRaw> {
  let rateRetries = 0;
  let transientRetries = 0;
  let waitedMs = 0;
  for (;;) {
    if (callSignal.aborted) throw new FieldcallError("unavailable");
    const attemptSignal = combineSignals([callSignal], FIELDCALL_REQUEST_TIMEOUT_MS);
    let attempt: Attempt;
    try {
      attempt = await attemptOnce(url, key, attemptSignal.signal, label);
    } finally {
      attemptSignal.dispose();
    }
    if (attempt.kind === "ok") return { data: attempt.data, keyExpiresAt: attempt.keyExpiresAt };
    if (callSignal.aborted) throw new FieldcallError("unavailable");
    if (attempt.kind === "transient" && attempt.badBody)
      throw new FieldcallError("bad_response", attempt.status);
    if (attempt.kind === "too_big") {
      console.warn(`[fieldcall] ${label} → 200 (body over the size limit)`);
      throw new FieldcallError("bad_response", 200);
    }

    let waitMs: number | null = null;
    if (attempt.kind === "rate_limited" && rateRetries < RATE_LIMIT_WAITS_MS.length) {
      waitMs = attempt.retryAfterMs ?? RATE_LIMIT_WAITS_MS[rateRetries];
      rateRetries += 1;
    } else if (attempt.kind === "transient" && transientRetries < 1) {
      waitMs = TRANSIENT_RETRY_WAIT_MS;
      transientRetries += 1;
    }
    const status = attempt.status ?? "network";
    if (waitMs === null || waitedMs + waitMs > FIELDCALL_MAX_RETRY_WAIT_MS) {
      console.warn(`[fieldcall] ${label} → ${status} (giving up)`);
      if (attempt.kind === "rate_limited") throw new FieldcallError("rate_limited", attempt.status);
      throw new FieldcallError(attempt.badBody ? "bad_response" : "unavailable", attempt.status);
    }
    console.warn(`[fieldcall] ${label} → ${status} (retry ${rateRetries + transientRetries})`);
    waitedMs += waitMs;
    await waitFor(waitMs, callSignal);
  }
}

function logRejected(template: string, err: unknown): void {
  if (
    err instanceof FieldcallError &&
    (err.code === "bad_response" || err.code === "contract_mismatch")
  ) {
    console.warn(
      `[fieldcall] response rejected path=${template} reason=${err.code} issues=${err.issueCount ?? 0}`,
    );
  }
}

export async function listFieldcallJobs(
  now: Date = new Date(),
  opts: { signal?: AbortSignal } = {},
): Promise<{ list: FcpList; keyExpiresAt: string | null }> {
  const config = getFieldcallConfig();
  if (!config) throw new FieldcallError("not_configured");
  const raw = await fieldcallGet(
    { kind: "list", since: effectiveSince(config.importSince, now), limit: 100 },
    { ...opts, config },
  );
  try {
    return { list: parseFieldcallList(raw.data), keyExpiresAt: raw.keyExpiresAt };
  } catch (err) {
    logRejected(LIST_PATH, err);
    throw err;
  }
}

export async function getFieldcallPayload(
  jobId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<FieldcallPayloadResult> {
  const config = getFieldcallConfig();
  if (!config) throw new FieldcallError("not_configured");
  const raw = await fieldcallGet({ kind: "payload", jobId }, { ...opts, config });
  try {
    return parseFieldcallPayload(raw.data, config.base);
  } catch (err) {
    logRejected(PAYLOAD_PATH_TEMPLATE, err);
    throw err;
  }
}

export async function getFieldcallReportStatus(
  jobId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<FcpReportStatus> {
  const raw = await fieldcallGet({ kind: "report", jobId }, { ...opts, deadlineMs: 5_000 });
  return parseFieldcallReportStatus(raw.data);
}
export async function putFieldcallReport(
  jobId: string,
  body: FcpReportPutBody,
  opts: { timeoutMs: number; signal?: AbortSignal },
): Promise<FcpReportPutResult> {
  const config = getFieldcallConfig();
  if (!config) throw new FieldcallError("not_configured");
  if (!isUuid(jobId)) throw new FieldcallError("not_found");
  const json = JSON.stringify(body);
  if (Buffer.byteLength(json) > 16_384) throw new FieldcallError("bad_response");
  const signal = combineSignals([opts.signal], opts.timeoutMs);
  try {
    const result = await attemptOnce(
      `${config.base}${LIST_PATH}/${jobId}/report`,
      config.key,
      signal.signal,
      `PUT ${REPORT_PATH_TEMPLATE}`,
      { method: "PUT", body: json },
    );
    if (result.kind === "ok") return parseFieldcallReportPut(result.data);
    if (result.kind === "rate_limited") throw new FieldcallError("rate_limited", result.status);
    if (result.kind === "too_big") throw new FieldcallError("bad_response", 200);
    throw new FieldcallError(result.badBody ? "bad_response" : "unavailable", result.status);
  } finally {
    signal.dispose();
  }
}
export const isRetryableFieldcallError = (e: unknown): boolean =>
  e instanceof FieldcallError &&
  (e.code === "unavailable" || e.code === "rate_limited" || (e.status ?? 0) >= 500);
