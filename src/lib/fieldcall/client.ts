import "server-only";
import { type FieldcallConfig, getFieldcallConfig } from "./config";
import { effectiveSince } from "./dates";
import { FCP_ERROR_CODES, FieldcallError } from "./errors";
import { isUuid } from "./ids";
import {
  type FcpList,
  type FieldcallPayloadResult,
  parseFieldcallList,
  parseFieldcallPayload,
} from "./schema";

/**
 * GET-only FieldCall Pro client. The key is read only in config.ts, sent only as the Bearer
 * header, and never logged. Logs carry a path template, a status and a retry note; never an id,
 * a query, a body, a header or a schema detail.
 */
export const FIELDCALL_USER_AGENT = "SewerTime-InspectionFormFiller/1.0";
export const FIELDCALL_REQUEST_TIMEOUT_MS = 15_000;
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

type Target = { kind: "list"; since: string; limit: number } | { kind: "payload"; jobId: string };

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
  | { kind: "transient"; status?: number; badBody?: boolean };

function retryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds, RETRY_AFTER_CAP_S) * 1000;
}

/** The `error` value of a 4xx body, only when it is one of the contract's known codes. */
async function knownErrorCode(res: Response): Promise<string> {
  try {
    const body = JSON.parse(await res.text()) as { error?: unknown };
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
): Promise<Attempt> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        "User-Agent": FIELDCALL_USER_AGENT,
      },
      redirect: "error",
      cache: "no-store",
      signal,
    });
  } catch {
    return { kind: "transient" }; // network error, redirect refused, or the 15 s timeout
  }
  if (res.status === 200) {
    let data: unknown;
    try {
      data = JSON.parse(await res.text());
    } catch {
      return { kind: "transient", status: 200, badBody: true };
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

  const known: Record<number, "auth_failed" | "not_found" | "not_ready" | "bad_response"> = {
    400: "bad_response",
    401: "auth_failed",
    403: "auth_failed",
    404: "not_found",
    409: "not_ready",
  };
  const code = known[res.status];
  if (res.status >= 400 && res.status < 500) {
    console.warn(`[fieldcall] ${label} → ${res.status} code=${await knownErrorCode(res)}`);
  }
  throw new FieldcallError(code ?? "unavailable", res.status);
}

/**
 * GET only. Retries: 429 → 1 s then 2 s (or Retry-After, capped at 5 s); 5xx / network / timeout /
 * non-JSON 200 → one retry after 1 s; total waiting ≤ 6 s. `jobId`, when given, must be a uuid
 * (otherwise FieldcallError("not_found") and no request).
 */
export async function fieldcallGet(
  target: Target,
  opts: { signal?: AbortSignal; config?: FieldcallConfig } = {},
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
    url = `${config.base}${LIST_PATH}/${target.jobId}`;
    label = `GET ${PAYLOAD_PATH_TEMPLATE}`;
  }

  let rateRetries = 0;
  let transientRetries = 0;
  let waitedMs = 0;
  for (;;) {
    if (opts.signal?.aborted) throw new FieldcallError("unavailable");
    const attemptSignal = combineSignals([opts.signal], FIELDCALL_REQUEST_TIMEOUT_MS);
    let attempt: Attempt;
    try {
      attempt = await attemptOnce(url, config.key, attemptSignal.signal, label);
    } finally {
      attemptSignal.dispose();
    }
    if (attempt.kind === "ok") return { data: attempt.data, keyExpiresAt: attempt.keyExpiresAt };
    if (opts.signal?.aborted) throw new FieldcallError("unavailable");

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
    await waitFor(waitMs, opts.signal);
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
