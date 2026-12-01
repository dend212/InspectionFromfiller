import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetFieldcallConfigLogForTests } from "../config";
import { ADEQ_KEYS } from "../contract";
import { __resetRateLimitForTests } from "../rate-limit";
import {
  answered,
  FIXTURE_API_BASE,
  FIXTURE_MEDIA_ORIGIN,
  fullPayload,
  JOB_ID,
  listJob,
  listResponse,
  MEDIA_INLET,
  MEDIA_OUTLET,
  okPhoto,
} from "./fixtures";

/**
 * Runs the three routes with the REAL client, mapper, guard and photo copy, a faked network and
 * a faked database, over data full of things that must never reach a log: the key, a signed photo
 * URL and token, the customer's name, email and phone, the street, and database error text.
 */
const KEY = "sk_live_TESTKEYTESTKEYTESTKEY";
const SECRETS = [
  KEY,
  "TESTKEYTESTKEY",
  "sk_live_",
  "TESTTOKEN",
  "Pat Lopez",
  "pat@example.test",
  "mike@example.test",
  "4821 E Cactus Rd",
  "Cactus",
  "480-555-0142",
  "217-35-012",
  "Failed query",
  "params:",
  "https://",
  "http://",
  "Bearer",
];

const h = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserRole: vi.fn(),
  find: vi.fn(),
  insert: vi.fn(),
  loadProfile: vi.fn(),
  resolveInspector: vi.fn(),
  replaceIssues: vi.fn(),
  candidates: vi.fn(),
  loadLinked: vi.fn(),
  createRun: vi.fn(),
  after: vi.fn(),
  upload: vi.fn(),
  batch: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: h.getUser } }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({
  getUserRole: h.getUserRole,
  checkInspectionAccess: async () => ({ allowed: true, role: "office_staff" }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ upload: h.upload, remove: vi.fn() }) } }),
}));
vi.mock("@/lib/fieldcall/import-store", () => ({
  findInspectionsByFcpJobIds: h.find,
  insertFieldcallInspection: h.insert,
  loadProfile: h.loadProfile,
  resolveInspector: h.resolveInspector,
  replacePhotoIssues: h.replaceIssues,
  loadInspectorCandidates: h.candidates,
  loadLinkedInspection: h.loadLinked,
}));
vi.mock("@/lib/fieldcall/photo-store", () => ({
  insertFieldcallPhotoRow: async () => "inserted",
  listSourceRefs: async () => new Set<string>(),
}));
vi.mock("@/lib/inspection-matches/find", () => ({ findPossibleDuplicatesBatch: h.batch }));
vi.mock("@/lib/prefill/run-store", () => ({ createRun: h.createRun }));
vi.mock("@/lib/prefill/run-prefill", () => ({ runPrefill: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: h.after,
}));

import { POST as importJob } from "@/app/api/fieldcall/import/route";
import { GET as listJobs } from "@/app/api/fieldcall/jobs/route";
import { POST as retryPhotos } from "@/app/api/inspections/[id]/fieldcall/photos/route";

const INSPECTION = "0b9f1c52-7a8e-4a55-9a43-1d2f3e4a5b6c";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const post = (body: unknown) =>
  new Request("http://localhost/api/fieldcall/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

let jpeg: Buffer;
let lines: string[];
let fetchMock: ReturnType<typeof vi.fn>;

/** Payload full of private data, with both baffle photos */
function payload() {
  const K = ADEQ_KEYS;
  return fullPayload({
    onSite: {
      answers: {
        [K.inletBaffle]: answered(
          K.inletBaffle,
          "present_operational",
          "Present, working",
          okPhoto(MEDIA_INLET),
        ),
        [K.outletBaffle]: answered(
          K.outletBaffle,
          "present_operational",
          "Present, working",
          okPhoto(MEDIA_OUTLET),
        ),
        [K.notableConcerns]: answered(
          K.notableConcerns,
          "Call Pat Lopez at 480-555-0142",
          "Call Pat Lopez at 480-555-0142",
        ),
      },
    },
  });
}

function fakeNetwork(
  opts: { payloadStatus?: number; payloadBody?: unknown; photoStatus?: number } = {},
) {
  fetchMock.mockImplementation(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith(FIXTURE_MEDIA_ORIGIN)) {
      return opts.photoStatus && opts.photoStatus !== 200
        ? new Response("no", { status: opts.photoStatus })
        : new Response(new Uint8Array(jpeg), {
            status: 200,
            headers: { "content-type": "image/jpeg" },
          });
    }
    if (url.startsWith(`${FIXTURE_API_BASE}/api/integrations/iff/v1/adeq-jobs/`)) {
      return json(opts.payloadStatus ?? 200, opts.payloadBody ?? payload());
    }
    return json(200, listResponse([listJob()]));
  });
}

function leaks(): string[] {
  const text = lines.join("\n");
  return SECRETS.filter((s) => text.includes(s));
}

beforeEach(async () => {
  vi.clearAllMocks();
  __resetFieldcallConfigLogForTests();
  __resetRateLimitForTests();
  vi.stubEnv("FIELDCALL_API_BASE", FIXTURE_API_BASE);
  vi.stubEnv("FIELDCALL_API_KEY", KEY);
  vi.stubEnv("FIELDCALL_MEDIA_ORIGIN", FIXTURE_MEDIA_ORIGIN);
  vi.stubEnv("FIELDCALL_IMPORT_SINCE", "2026-11-01");
  vi.stubEnv("FIELDCALL_DEFAULT_INSPECTOR_ID", "33333333-3333-4333-8333-333333333333");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  lines = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      lines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    });
  }
  jpeg = await sharp({ create: { width: 30, height: 20, channels: 3, background: "#369" } })
    .jpeg()
    .toBuffer();
  h.getUser.mockResolvedValue({ data: { user: { id: "11111111-1111-4111-8111-111111111111" } } });
  h.getUserRole.mockResolvedValue("office_staff");
  h.find.mockResolvedValue([]);
  h.insert.mockResolvedValue(INSPECTION);
  h.loadProfile.mockResolvedValue({ fullName: "Mike Ruiz", email: "mike@example.test" });
  h.resolveInspector.mockResolvedValue({
    id: "33333333-3333-4333-8333-333333333333",
    fullName: "Daniel Endres",
  });
  h.candidates.mockResolvedValue([
    { id: "33333333-3333-4333-8333-333333333333", fullName: "Daniel Endres" },
  ]);
  h.loadLinked.mockResolvedValue({
    id: INSPECTION,
    inspectorId: "11111111-1111-4111-8111-111111111111",
    status: "draft",
    fcpJobId: JOB_ID,
    fcpJobNumber: "J260176",
    fcpImportIssues: [],
  });
  h.createRun.mockResolvedValue("run-1");
  h.upload.mockResolvedValue({ error: null });
  h.batch.mockResolvedValue(new Map());
  h.replaceIssues.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("nothing private reaches a log line", () => {
  it("the checks can see a leak (the harness is not blind)", () => {
    lines.push(`oops ${KEY}`);
    expect(leaks()).toContain(KEY);
  });

  it("job list: success", async () => {
    fakeNetwork();
    expect((await listJobs()).status).toBe(200);
    expect(fetchMock).toHaveBeenCalled();
    expect(leaks()).toEqual([]);
  });

  it("job list: FieldCall rejects the key", async () => {
    fetchMock.mockResolvedValue(json(401, { error: "unauthorized", detail: `${KEY} Pat Lopez` }));
    expect((await listJobs()).status).toBe(502);
    expect(leaks()).toEqual([]);
  });

  it("job list: a database error whose text holds the customer's details", async () => {
    fakeNetwork();
    h.find.mockRejectedValue(
      Object.assign(new Error("Failed query: params: Pat Lopez, 4821 E Cactus Rd"), {
        cause: { code: "08006" },
      }),
    );
    expect((await listJobs()).status).toBe(500);
    expect(leaks()).toEqual([]);
  });

  it("import: success with both photos", async () => {
    fakeNetwork();
    const res = await importJob(post({ jobId: JOB_ID }));
    expect(res.status).toBe(201);
    expect((await res.json()).photos).toEqual({ copied: 2, failed: 0 });
    expect(lines.some((l) => l.includes("[fieldcall-import] imported job=J260176"))).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("import failure 1: FieldCall answers with a response this app cannot read", async () => {
    fakeNetwork({ payloadBody: { ...payload(), surprise: "Pat Lopez 480-555-0142" } });
    expect((await importJob(post({ jobId: JOB_ID }))).status).toBe(502);
    expect(h.insert).not.toHaveBeenCalled();
    expect(leaks()).toEqual([]);
  });

  it("import failure 2: the database refuses the insert, with the customer's data in its message", async () => {
    fakeNetwork();
    h.insert.mockRejectedValue(
      Object.assign(
        new Error("Failed query: insert … params: Pat Lopez,pat@example.test,4821 E Cactus Rd"),
        { cause: { code: "08006" }, params: ["Pat Lopez"] },
      ),
    );
    expect((await importJob(post({ jobId: JOB_ID }))).status).toBe(500);
    expect(leaks()).toEqual([]);
  });

  it("import failure 3: the photos cannot be downloaded", async () => {
    fakeNetwork({ photoStatus: 403 });
    const res = await importJob(post({ jobId: JOB_ID }));
    expect(res.status).toBe(201);
    expect((await res.json()).photos.failed).toBe(2);
    expect(leaks()).toEqual([]);
  });

  it("import failure 4: the photo storage throws with a URL and token in its message", async () => {
    fakeNetwork();
    h.upload.mockRejectedValue(
      new Error(`upload to ${FIXTURE_MEDIA_ORIGIN}/x?token=TESTTOKEN failed for Pat Lopez`),
    );
    const res = await importJob(post({ jobId: JOB_ID }));
    expect(res.status).toBe(201);
    expect(leaks()).toEqual([]);
  });

  it("photo retry: success and failure", async () => {
    fakeNetwork();
    const call = () =>
      retryPhotos(new Request("http://localhost/x", { method: "POST" }), {
        params: Promise.resolve({ id: INSPECTION }),
      });
    expect((await call()).status).toBe(200);
    fakeNetwork({
      payloadStatus: 500,
      payloadBody: { error: "internal_error", detail: "Pat Lopez" },
    });
    vi.useFakeTimers();
    const pending = call();
    await vi.runAllTimersAsync();
    expect((await pending).status).toBe(503);
    vi.useRealTimers();
    expect(leaks()).toEqual([]);
  });
});
