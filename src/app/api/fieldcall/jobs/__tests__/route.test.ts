import { beforeEach, describe, expect, it, vi } from "vitest";
import { JOB_ID, listJob, listResponse } from "@/lib/fieldcall/__tests__/fixtures";
import { FieldcallError, type FieldcallErrorCode } from "@/lib/fieldcall/errors";
import { __resetRateLimitForTests } from "@/lib/fieldcall/rate-limit";

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserRole: vi.fn(),
  list: vi.fn(),
  config: vi.fn(),
  find: vi.fn(),
  profile: vi.fn(),
  candidates: vi.fn(),
  batch: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: m.getUser } }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ getUserRole: m.getUserRole }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/fieldcall/client", () => ({ listFieldcallJobs: m.list }));
vi.mock("@/lib/fieldcall/config", () => ({ getFieldcallConfig: m.config }));
vi.mock("@/lib/inspection-matches/find", () => ({ findPossibleDuplicatesBatch: m.batch }));
vi.mock("@/lib/fieldcall/import-store", () => ({
  findInspectionsByFcpJobIds: m.find,
  loadProfile: m.profile,
  loadInspectorCandidates: m.candidates,
}));

import { GET, maxDuration } from "../route";

const USER = {
  id: "user-1",
  email: "  Mike@Example.TEST ",
  email_confirmed_at: "2026-01-01T00:00:00.000Z",
};
const DEFAULT = "33333333-3333-4333-8333-333333333333";
const OTHER_JOB = "9a6ce4db-2fbc-4607-8cb6-69030e616d6b";
const PII = [
  "Pat Lopez",
  "mike@example.test",
  "anna@example.test",
  "217-35-012",
  "85254",
  "ADEQ Inspection",
];

const MINE = listJob();
const NOT_MINE = listJob({
  jobId: OTHER_JOB,
  jobNumber: "J260177",
  customerName: "Sue Alvarez",
  techs: [
    {
      userId: "cc1e7b77-139f-44ab-9002-b1a617fdf2ad",
      name: "Anna Bell",
      email: "anna@example.test",
      primary: true,
    },
  ],
  report: { holdUntilPaid: true, payment: "owed", balanceCents: 35_000 },
});

let errorSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;
let infoSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;

const call = () => GET();
const consoleText = () =>
  JSON.stringify([errorSpy, warnSpy, infoSpy, logSpy].flatMap((s) => s.mock.calls));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  __resetRateLimitForTests();
  m.getUser.mockResolvedValue({ data: { user: USER } });
  m.getUserRole.mockResolvedValue("field_tech");
  m.list.mockResolvedValue({ list: listResponse([MINE, NOT_MINE]), keyExpiresAt: null });
  m.config.mockReturnValue({ defaultInspectorId: DEFAULT });
  m.find.mockResolvedValue([]);
  m.profile.mockResolvedValue({ fullName: "Mike Ruiz", email: "  Mike@Example.TEST " });
  m.candidates.mockResolvedValue([{ id: DEFAULT, fullName: "Daniel Endres" }]);
  m.batch.mockResolvedValue(new Map());
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("GET /api/fieldcall/jobs: access", () => {
  it("401 signed out, FieldCall not called", async () => {
    m.getUser.mockResolvedValue({ data: { user: null } });
    expect((await call()).status).toBe(401);
    expect(m.list).not.toHaveBeenCalled();
  });
  it("403 for a missing role, FieldCall not called", async () => {
    m.getUserRole.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
    expect(m.list).not.toHaveBeenCalled();
  });
  it.each(["admin", "office_staff", "field_tech"])("200 for %s", async (role) => {
    m.getUserRole.mockResolvedValue(role);
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).role).toBe(role);
  });
  it("maxDuration is 30 and the answer is never cached", async () => {
    expect(maxDuration).toBe(30);
    expect((await call()).headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("field_tech: who counts as on the job", () => {
  const MISMATCH =
    "Your sign-in email and your profile email don't match, so FieldCall jobs can't be matched to you. Ask an admin.";
  const expectRefused = async () => {
    const res = await call();
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("email_mismatch");
    expect(body.error).toBe(MISMATCH);
    expect(JSON.stringify(body)).not.toContain(OTHER_JOB);
    expect(m.list).not.toHaveBeenCalled();
  };
  it("session and profile email equal: sees the jobs they were on", async () => {
    m.profile.mockResolvedValue({ fullName: "Mike Ruiz", email: " MIKE@example.test" });
    const body = await (await call()).json();
    expect(body.jobs.map((j: { jobId: string }) => j.jobId)).toEqual([JOB_ID]);
  });
  it("the session email was changed to a colleague's: refused, nothing of theirs is shown", async () => {
    m.getUser.mockResolvedValue({ data: { user: { ...USER, email: "anna@example.test" } } });
    await expectRefused();
  });
  it("the profile differs from the session: refused", async () => {
    m.profile.mockResolvedValue({ fullName: "Mike Ruiz", email: "anna@example.test" });
    await expectRefused();
  });
  it.each([
    ["no profile row", null],
    ["a null profile email", { fullName: "Mike Ruiz", email: null }],
    ["an empty profile email", { fullName: "Mike Ruiz", email: "" }],
  ])("%s: refused", async (_n, profile) => {
    m.profile.mockResolvedValue(profile);
    await expectRefused();
  });
  it.each([
    ["no email", { ...USER, email: undefined }],
    ["an unconfirmed email", { ...USER, email_confirmed_at: null }],
  ])("a session with %s: refused and FieldCall is not even called", async (_n, user) => {
    m.getUser.mockResolvedValue({ data: { user } });
    await expectRefused();
  });
  it("office staff and admins are not checked against a profile email", async () => {
    m.getUserRole.mockResolvedValue("office_staff");
    m.profile.mockResolvedValue(null);
    m.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    expect((await call()).status).toBe(200);
    expect(m.profile).not.toHaveBeenCalled();
  });
  it("sees only jobs they were on (email compared ignoring case and spaces)", async () => {
    const body = await (await call()).json();
    expect(body.jobs.map((j: { jobId: string }) => j.jobId)).toEqual([JOB_ID]);
    expect(body.jobs[0].meIsOnJob).toBe(true);
  });
  it("gets no payment, inspectors, default inspector, key expiry, tech email, customer name or other job", async () => {
    m.list.mockResolvedValue({
      list: listResponse([MINE, NOT_MINE]),
      keyExpiresAt: "2026-12-10T00:00:00.000Z",
    });
    const text = JSON.stringify(await (await call()).json());
    for (const word of [
      "payment",
      "inspectors",
      "defaultInspectorId",
      "keyExpiresAt",
      ...PII,
      "Sue Alvarez",
      "J260177",
      OTHER_JOB,
    ]) {
      expect(text).not.toContain(word);
    }
    expect(m.candidates).not.toHaveBeenCalled();
  });
  it("asks for duplicates only for the rows they can see, as a non-privileged viewer", async () => {
    await call();
    const [items, viewer] = m.batch.mock.calls[0];
    expect(items.map((i: { key: string }) => i.key)).toEqual([JOB_ID]);
    expect(viewer).toEqual({ userId: "user-1", privileged: false });
  });
});

describe("office_staff and admin", () => {
  beforeEach(() => m.getUserRole.mockResolvedValue("office_staff"));

  it("sees every job with payment, the inspector list and the default inspector", async () => {
    const body = await (await call()).json();
    expect(body.jobs).toHaveLength(2);
    expect(body.jobs[0].payment).toEqual({ status: "clear", balanceCents: null });
    expect(body.jobs[1].payment).toEqual({ status: "owed", balanceCents: 35_000 });
    expect(body.inspectors).toEqual([{ id: DEFAULT, fullName: "Daniel Endres" }]);
    expect(body.defaultInspectorId).toBe(DEFAULT);
    expect(body.jobs[1].meIsOnJob).toBe(false);
  });
  it("never puts customer name, tech emails, user ids, APN, ZIP or job type on the wire", async () => {
    const text = JSON.stringify(await (await call()).json());
    for (const word of [...PII, "Sue Alvarez", "cc1e7b77", "adeq_gws432"])
      expect(text).not.toContain(word);
  });
  it("shows the row the way the picker prints it", async () => {
    const [row] = (await (await call()).json()).jobs;
    expect(row).toMatchObject({
      jobId: JOB_ID,
      jobNumber: "J260176",
      status: "complete",
      inspectionDate: "2026-12-11",
      street: "4821 E Cactus Rd",
      city: "Scottsdale",
      techShortNames: ["Mike R."],
      onSite: {
        checklist: "adeq_onsite",
        requiredTotal: 11,
        requiredDone: 11,
        photos: 2,
        finishedWithOverride: false,
      },
      existing: null,
    });
  });
  it("leaves the default out when it is not in the inspector list", async () => {
    m.candidates.mockResolvedValue([{ id: "a", fullName: "Zed Admin" }]);
    const body = await (await call()).json();
    expect(body.defaultInspectorId).toBeUndefined();
  });
  it("office_staff never gets keyExpiresAt, even when the key is about to expire", async () => {
    m.list.mockResolvedValue({
      list: listResponse([MINE]),
      keyExpiresAt: "2026-12-10T00:00:00.000Z",
    });
    expect((await (await call()).json()).keyExpiresAt).toBeUndefined();
  });
  it("asks for duplicates as a privileged viewer, excluding each row's own import", async () => {
    await call();
    const [items, viewer, opts] = m.batch.mock.calls[0];
    expect(viewer).toEqual({ userId: "user-1", privileged: true });
    expect(opts).toEqual({ limit: 3 });
    expect(items[0]).toMatchObject({ key: JOB_ID, excludeFcpJobIds: [JOB_ID] });
    expect(items[0].query.zip5).toBe("85254");
  });
});

describe("key expiry (admin only)", () => {
  beforeEach(() => m.getUserRole.mockResolvedValue("admin"));
  const daysOut = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
  it("shown when the key expires within 30 days", async () => {
    const iso = daysOut(20);
    m.list.mockResolvedValue({ list: listResponse([MINE]), keyExpiresAt: iso });
    expect((await (await call()).json()).keyExpiresAt).toBe(iso);
  });
  it("hidden when it is 60 days out, missing or unreadable", async () => {
    for (const v of [daysOut(60), null, "not a date"]) {
      m.list.mockResolvedValue({ list: listResponse([MINE]), keyExpiresAt: v });
      expect((await (await call()).json()).keyExpiresAt).toBeUndefined();
    }
  });
});

describe("existing drafts", () => {
  const link = (inspectorId: string) => [
    { id: "insp-9", inspectorId, status: "draft", fcpJobId: JOB_ID },
  ];
  it("own draft: canOpen with id and status", async () => {
    m.find.mockResolvedValue(link("user-1"));
    expect((await (await call()).json()).jobs[0].existing).toEqual({
      canOpen: true,
      inspectionId: "insp-9",
      status: "draft",
    });
  });
  it("office_staff can open another inspector's draft", async () => {
    m.getUserRole.mockResolvedValue("office_staff");
    m.find.mockResolvedValue(link("user-2"));
    expect((await (await call()).json()).jobs[0].existing).toEqual({
      canOpen: true,
      inspectionId: "insp-9",
      status: "draft",
    });
  });
  it("field_tech on another's draft: exactly { canOpen: false } and no inspection id anywhere", async () => {
    m.find.mockResolvedValue(link("user-2"));
    const body = await (await call()).json();
    expect(body.jobs[0].existing).toEqual({ canOpen: false });
    expect(JSON.stringify(body)).not.toContain("insp-9");
  });
});

describe("FieldCall failures", () => {
  it.each<[FieldcallErrorCode, number, string]>([
    ["not_configured", 503, "fieldcall_not_configured"],
    ["auth_failed", 502, "fieldcall_auth_failed"],
    ["rate_limited", 503, "fieldcall_rate_limited"],
    ["unavailable", 503, "fieldcall_unavailable"],
    ["bad_response", 502, "fieldcall_bad_response"],
    ["contract_mismatch", 502, "fieldcall_contract_mismatch"],
    ["not_found", 503, "fieldcall_unavailable"],
  ])("%s → %i %s", async (code, status, route) => {
    m.list.mockRejectedValue(new FieldcallError(code, 418));
    const res = await call();
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(route);
  });
  it("an unexpected error → 500, class name only in the log", async () => {
    m.list.mockRejectedValue(new TypeError("Pat Lopez 4821 E Cactus Rd"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(consoleText()).toContain("[fieldcall] job list failed: TypeError");
    expect(consoleText()).not.toContain("Pat Lopez");
  });
});

describe("duplicates and database", () => {
  it("a failed duplicate lookup still answers 200 with matchCheckFailed", async () => {
    m.batch.mockRejectedValue(
      Object.assign(new Error("Failed query params: 4821 E Cactus"), { cause: { code: "08006" } }),
    );
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).matchCheckFailed).toBe(true);
    expect(consoleText()).not.toContain("Cactus");
  });
  it("attaches possibleMatches only when there is something to show", async () => {
    const found = { matches: [], hiddenCount: 2, truncated: false };
    m.batch.mockResolvedValue(new Map([[JOB_ID, found]]));
    expect((await (await call()).json()).jobs[0].possibleMatches).toEqual(found);
    m.batch.mockResolvedValue(
      new Map([[JOB_ID, { matches: [], hiddenCount: 0, truncated: false }]]),
    );
    expect((await (await call()).json()).jobs[0].possibleMatches).toBeUndefined();
  });
  it("truncated is passed on only when true", async () => {
    expect((await (await call()).json()).truncated).toBeUndefined();
    m.list.mockResolvedValue({ list: listResponse([MINE], true), keyExpiresAt: null });
    expect((await (await call()).json()).truncated).toBe(true);
  });
  it("a database failure → 500 internal; the log holds only the safe line", async () => {
    m.find.mockRejectedValue(
      Object.assign(new Error("Failed query: select … params: Pat Lopez"), {
        cause: { code: "08006" },
      }),
    );
    const res = await call();
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("internal");
    expect(errorSpy).toHaveBeenCalledWith(
      "[fieldcall-import] db error scope=jobs_existing_lookup job=- code=08006 constraint=-",
    );
    for (const word of PII) expect(consoleText()).not.toContain(word);
  });
});

describe("rate limit", () => {
  it("the 11th call in a minute gets 429 and FieldCall is not called again", async () => {
    for (let i = 0; i < 10; i++) expect((await call()).status).toBe(200);
    m.list.mockClear();
    const res = await call();
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.code).toBe("rate_limited");
    expect(body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(m.list).not.toHaveBeenCalled();
  });
  it("is per user", async () => {
    for (let i = 0; i < 10; i++) await call();
    m.getUser.mockResolvedValue({ data: { user: { ...USER, id: "user-2" } } });
    expect((await call()).status).toBe(200);
  });
});

describe("log safety", () => {
  it("success path logs nothing with customer data", async () => {
    m.getUserRole.mockResolvedValue("admin");
    await call();
    for (const word of [...PII, "Sue Alvarez", "Cactus", "https://"])
      expect(consoleText()).not.toContain(word);
  });
});
