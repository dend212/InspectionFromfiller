import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FIELDCALL_USER_AGENT,
  fieldcallGet,
  getFieldcallPayload,
  LIST_PATH,
  listFieldcallJobs,
  readBodyCapped,
} from "../client";
import { __resetFieldcallConfigLogForTests } from "../config";
import { FieldcallError } from "../errors";
import { fullPayload, JOB_ID, listResponse } from "./fixtures";

const KEY = "sk_live_TESTKEYTESTKEYTESTKEY";
const ENV = {
  FIELDCALL_API_BASE: "https://fcp.example.test",
  FIELDCALL_API_KEY: KEY,
  FIELDCALL_MEDIA_ORIGIN: "https://media.example.test",
  FIELDCALL_IMPORT_SINCE: "2026-12-08",
};
const NOW = new Date("2026-12-20T12:00:00Z");

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

let fetchMock: ReturnType<typeof vi.fn>;
let logs: string[];

function spyConsole() {
  logs = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(" "));
    });
  }
}

/** Run a promise to settlement under fake timers, returning the outcome. */
async function settle<T>(p: Promise<T>): Promise<{ ok: true; v: T } | { ok: false; e: unknown }> {
  const out = p.then(
    (v) => ({ ok: true as const, v }),
    (e) => ({ ok: false as const, e }),
  );
  await vi.runAllTimersAsync();
  return out;
}
const codeOf = (r: { ok: boolean; e?: unknown }) =>
  !r.ok && r.e instanceof FieldcallError ? r.e.code : "none";

beforeEach(() => {
  __resetFieldcallConfigLogForTests();
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  spyConsole();
});
afterEach(() => {
  // 14: nothing sensitive ever reaches a console call
  const all = logs.join("\n");
  for (const bad of [
    "sk_live_",
    "token=",
    "storage/v1",
    "Pat Lopez",
    JOB_ID,
    "TESTTOKEN",
    "since=",
  ]) {
    expect(all).not.toContain(bad);
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("configuration", () => {
  it.each([
    ["no key", { FIELDCALL_API_KEY: "" }],
    ["key not sk_live_", { FIELDCALL_API_KEY: "pk_live_TESTKEYTESTKEYTESTKEY" }],
    ["base http", { FIELDCALL_API_BASE: "http://fcp.example.test" }],
    ["base with a path", { FIELDCALL_API_BASE: "https://fcp.example.test/x" }],
    ["media origin missing", { FIELDCALL_MEDIA_ORIGIN: "" }],
    ["since 2026-13-01", { FIELDCALL_IMPORT_SINCE: "2026-13-01" }],
  ])("not_configured: %s, and fetch is never called", async (_n, over) => {
    for (const [k, v] of Object.entries(over)) vi.stubEnv(k, v);
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe("not_configured");
    const p = await settle(getFieldcallPayload(JOB_ID));
    expect(codeOf(p)).toBe("not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("request shape", () => {
  it("sends GET with Bearer, Accept, User-Agent, redirect error, cache no-store", async () => {
    fetchMock.mockResolvedValue(json(200, listResponse()));
    await settle(listFieldcallJobs(NOW));
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({
      Authorization: `Bearer ${KEY}`,
      Accept: "application/json",
      "User-Agent": FIELDCALL_USER_AGENT,
    });
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.body).toBeUndefined();
  });

  it("list URL is base + LIST_PATH + ?since&limit=100 with no other query keys", async () => {
    fetchMock.mockResolvedValue(json(200, listResponse()));
    await settle(listFieldcallJobs(NOW));
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe(`https://fcp.example.test${LIST_PATH}`);
    expect([...url.searchParams.keys()].sort()).toEqual(["limit", "since"]);
    expect(url.searchParams.get("since")).toBe("2026-12-08");
    expect(url.searchParams.get("limit")).toBe("100");
  });

  it("a since older than 364 days is clamped", async () => {
    fetchMock.mockResolvedValue(json(200, listResponse()));
    vi.setSystemTime(new Date("2028-01-01T12:00:00Z"));
    await settle(listFieldcallJobs());
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get("since")).toBe("2027-01-02");
  });

  it("payload URL is base + LIST_PATH + /<uuid>, no query", async () => {
    fetchMock.mockResolvedValue(json(200, fullPayload()));
    const r = await settle(getFieldcallPayload(JOB_ID));
    expect(r.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://fcp.example.test${LIST_PATH}/${JOB_ID}`);
  });

  it("a non-uuid jobId is not_found and fetch is not called", async () => {
    const r = await settle(getFieldcallPayload("../../etc/passwd"));
    expect(codeOf(r)).toBe("not_found");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("status mapping", () => {
  it.each([
    [401, { error: "wrong_key_scope" }, "auth_failed"],
    [401, { error: "Not authenticated" }, "auth_failed"],
    [401, "<html>nope</html>", "auth_failed"],
    [403, { error: "x" }, "auth_failed"],
    [404, { error: "not_found" }, "not_found"],
    [409, { error: "not_ready" }, "not_ready"],
    [400, { error: "invalid_query" }, "bad_response"],
    [418, { error: "teapot" }, "unavailable"],
  ])("%s %j → %s", async (status, body, code) => {
    fetchMock.mockResolvedValue(json(status as number, body));
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe(code);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no retry on a 4xx
  });

  it("400 invalid_query logs the known code; a script body logs code=-", async () => {
    fetchMock.mockResolvedValue(json(400, { error: "invalid_query" }));
    await settle(listFieldcallJobs(NOW));
    expect(logs.join("\n")).toContain("code=invalid_query");
    logs.length = 0;
    fetchMock.mockResolvedValue(json(400, { error: "<script>alert(1)</script>" }));
    await settle(listFieldcallJobs(NOW));
    expect(logs.join("\n")).toContain("code=-");
    expect(logs.join("\n")).not.toContain("script");
  });
});

describe("retries", () => {
  it("503 then 200 succeeds after one retry (1 s)", async () => {
    fetchMock.mockResolvedValueOnce(json(503, {})).mockResolvedValueOnce(json(200, listResponse()));
    const t0 = Date.now();
    const r = await settle(listFieldcallJobs(NOW));
    expect(r.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Date.now() - t0).toBe(1000);
  });

  it("500 twice → unavailable", async () => {
    fetchMock.mockResolvedValue(json(500, { error: "internal_error" }));
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe("unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("network error then 200 succeeds", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(json(200, listResponse()));
    expect((await settle(listFieldcallJobs(NOW))).ok).toBe(true);
  });

  it("a refused redirect (TypeError) twice → unavailable", async () => {
    fetchMock.mockRejectedValue(new TypeError("redirect mode is set to error"));
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe("unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("429 with Retry-After: 2 then 200 succeeds after 2 s", async () => {
    fetchMock
      .mockResolvedValueOnce(json(429, { error: "rate_limited" }, { "retry-after": "2" }))
      .mockResolvedValueOnce(json(200, listResponse()));
    const t0 = Date.now();
    const r = await settle(listFieldcallJobs(NOW));
    expect(r.ok).toBe(true);
    expect(Date.now() - t0).toBe(2000);
  });

  it("429 three times → rate_limited, 1 s then 2 s", async () => {
    fetchMock.mockResolvedValue(json(429, { error: "rate_limited" }));
    const t0 = Date.now();
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe("rate_limited");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(Date.now() - t0).toBe(3000);
  });

  it("never waits more than 6 s in total", async () => {
    fetchMock.mockResolvedValue(json(429, {}, { "retry-after": "5" }));
    const t0 = Date.now();
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe("rate_limited");
    expect(Date.now() - t0).toBeLessThanOrEqual(6000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a hung request is aborted at 15 s and retried once; the 20 s overall deadline ends the second try", async () => {
    fetchMock.mockImplementation(
      (_u: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal?.addEventListener("abort", () => rej(new DOMException("x", "AbortError")));
        }),
    );
    const t0 = Date.now();
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe("unavailable");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Date.now() - t0).toBe(20_000);
  });

  describe("response body limits (review item 7)", () => {
    const CAP = 2 * 1024 * 1024;
    const enc = new TextEncoder();
    const jsonHeaders = { "content-type": "application/json" };

    function stream(chunks: Uint8Array[], opts: { hang?: boolean; onCancel?: () => void } = {}) {
      let i = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (i < chunks.length) {
            controller.enqueue(chunks[i++]);
            return undefined;
          }
          if (opts.hang) return new Promise<void>(() => {});
          controller.close();
          return undefined;
        },
        cancel() {
          opts.onCancel?.();
        },
      });
    }

    it("a body that trickles in and never ends hits the 20 s deadline: unavailable, no hang", async () => {
      fetchMock.mockImplementation(
        async () =>
          new Response(stream([enc.encode('{"schemaVersion":1,')], { hang: true }), {
            status: 200,
            headers: jsonHeaders,
          }),
      );
      const t0 = Date.now();
      const r = await settle(listFieldcallJobs(NOW));
      expect(codeOf(r)).toBe("unavailable");
      expect(Date.now() - t0).toBeLessThanOrEqual(20_000);
    });

    it("an oversized body (no content-length) is cut off at 2 MB: bad_response, stream cancelled, one request", async () => {
      let cancelled = false;
      const chunk = new Uint8Array(1024 * 1024).fill(32);
      fetchMock.mockImplementation(
        async () =>
          new Response(
            stream([chunk, chunk, chunk, chunk], { onCancel: () => (cancelled = true) }),
            {
              status: 200,
              headers: jsonHeaders,
            },
          ),
      );
      const r = await settle(listFieldcallJobs(NOW));
      expect(codeOf(r)).toBe("bad_response");
      expect(cancelled).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("a content-length over 2 MB is refused and the body is cancelled unread", async () => {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true;
        },
      });
      fetchMock.mockResolvedValue(
        new Response(body, {
          status: 200,
          headers: { ...jsonHeaders, "content-length": String(CAP + 1) },
        }),
      );
      const r = await settle(listFieldcallJobs(NOW));
      expect(codeOf(r)).toBe("bad_response");
      expect(cancelled).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("a body of exactly 2 MB is accepted, one byte more is not", async () => {
      const base = JSON.stringify(listResponse());
      const padded = (n: number) => base + " ".repeat(n - enc.encode(base).length);
      fetchMock.mockResolvedValueOnce(
        new Response(padded(CAP), { status: 200, headers: jsonHeaders }),
      );
      const ok = await settle(listFieldcallJobs(NOW));
      expect(ok.ok).toBe(true);
      fetchMock.mockResolvedValue(
        new Response(padded(CAP + 1), { status: 200, headers: jsonHeaders }),
      );
      expect(codeOf(await settle(listFieldcallJobs(NOW)))).toBe("bad_response");
    });

    it.each([
      "text/html",
      "text/plain; charset=utf-8",
      "application/xml",
      "",
    ])("a 200 with content type %j is bad_response", async (ct) => {
      fetchMock.mockImplementation(
        async () =>
          new Response(JSON.stringify(listResponse()), {
            status: 200,
            headers: ct ? { "content-type": ct } : {},
          }),
      );
      const r = await settle(listFieldcallJobs(NOW));
      expect(codeOf(r)).toBe("bad_response");
    });

    it.each([
      "application/json",
      "application/json; charset=utf-8",
      "Application/JSON",
      "application/problem+json",
    ])("a 200 with content type %j is accepted", async (ct) => {
      fetchMock.mockImplementation(
        async () =>
          new Response(JSON.stringify(listResponse()), {
            status: 200,
            headers: { "content-type": ct },
          }),
      );
      const r = await settle(listFieldcallJobs(NOW));
      expect(r.ok).toBe(true);
    });
  });

  it("a caller abort ends the call as unavailable", async () => {
    const ac = new AbortController();
    fetchMock.mockImplementation(
      (_u: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal?.addEventListener("abort", () => rej(new DOMException("x", "AbortError")));
        }),
    );
    const p = settle(
      fieldcallGet({ kind: "list", since: "2026-12-08", limit: 100 }, { signal: ac.signal }),
    );
    ac.abort();
    expect(codeOf(await p)).toBe("unavailable");
  });

  it("non-JSON 200 → bad_response without retry", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));
    const r = await settle(listFieldcallJobs(NOW));
    expect(codeOf(r)).toBe("bad_response");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("headers and parsing", () => {
  it("keyExpiresAt is read from X-Key-Expires-At; null when absent or not a date", async () => {
    fetchMock.mockResolvedValueOnce(
      json(200, listResponse(), { "x-key-expires-at": "2027-03-01T00:00:00.000Z" }),
    );
    const a = await settle(listFieldcallJobs(NOW));
    expect(a.ok && a.v.keyExpiresAt).toBe("2027-03-01T00:00:00.000Z");
    fetchMock.mockResolvedValueOnce(json(200, listResponse()));
    const b = await settle(listFieldcallJobs(NOW));
    expect(b.ok && b.v.keyExpiresAt).toBeNull();
    fetchMock.mockResolvedValueOnce(json(200, listResponse(), { "x-key-expires-at": "soon" }));
    const c = await settle(listFieldcallJobs(NOW));
    expect(c.ok && c.v.keyExpiresAt).toBeNull();
  });

  it("schemaVersion 2 → contract_mismatch; an extra top-level key → bad_response", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ...listResponse(), schemaVersion: 2 }));
    expect(codeOf(await settle(listFieldcallJobs(NOW)))).toBe("contract_mismatch");
    fetchMock.mockResolvedValueOnce(json(200, { ...listResponse(), extra: 1 }));
    expect(codeOf(await settle(listFieldcallJobs(NOW)))).toBe("bad_response");
    expect(logs.join("\n")).toMatch(/response rejected path=\S+ reason=bad_response issues=\d+/);
  });

  it("payload: full payload parses, jobUrl kept for the same origin", async () => {
    fetchMock.mockResolvedValue(json(200, fullPayload()));
    const r = await settle(getFieldcallPayload(JOB_ID));
    expect(r.ok && r.v.kind).toBe("full");
    expect(r.ok && r.v.jobUrl).toContain("https://fcp.example.test/jobs/");
  });
});

describe("readBodyCapped listens for the abort once (fix round 3, item 6a)", () => {
  const many = (n: number) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (many.i < n) controller.enqueue(new Uint8Array([97]));
        else controller.close();
        many.i += 1;
      },
    });
  many.i = 0;

  it("adds one abort listener however many chunks arrive, and removes everything when done", async () => {
    many.i = 0;
    const ac = new AbortController();
    const add = vi.spyOn(ac.signal, "addEventListener");
    const remove = vi.spyOn(ac.signal, "removeEventListener");
    const res = new Response(many(500));
    const out = await readBodyCapped(res, ac.signal, 1024 * 1024);
    expect(out).toEqual({ text: "a".repeat(500) });
    const added = add.mock.calls.filter(([type]) => type === "abort").length;
    const removed = remove.mock.calls.filter(([type]) => type === "abort").length;
    expect(added).toBe(1);
    expect(removed).toBe(added);
  });
  it("still stops at once when the signal fires mid-read", async () => {
    const ac = new AbortController();
    const hang = new Response(
      new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) }),
    );
    const p = readBodyCapped(hang, ac.signal, 1024);
    ac.abort();
    await expect(p).rejects.toThrow();
  });
});
