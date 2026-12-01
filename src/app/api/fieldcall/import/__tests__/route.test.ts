import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fullPayload,
  ITEM_IDS,
  JOB_ID,
  MEDIA_INLET,
  MEDIA_OUTLET,
  TECH_ID,
} from "@/lib/fieldcall/__tests__/fixtures";
import { ADEQ_KEYS } from "@/lib/fieldcall/contract";
import { FieldcallError, type FieldcallErrorCode } from "@/lib/fieldcall/errors";
import { countFilled, mapFieldcallJob } from "@/lib/fieldcall/map-job";
import { __resetRateLimitForTests, takeToken } from "@/lib/fieldcall/rate-limit";
import type { FieldcallPayloadResult } from "@/lib/fieldcall/schema";
import { fieldProvenanceSchema } from "@/lib/prefill/provenance-schema";

const h = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserRole: vi.fn(),
  config: vi.fn(),
  getPayload: vi.fn(),
  find: vi.fn(),
  insert: vi.fn(),
  loadProfile: vi.fn(),
  resolveInspector: vi.fn(),
  replaceIssues: vi.fn(),
  retry: vi.fn(),
  copy: vi.fn(),
  copyDeps: vi.fn(),
  createRun: vi.fn(),
  runPrefill: vi.fn(),
  after: vi.fn(),
  assertSchemas: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: h.getUser } }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ getUserRole: h.getUserRole }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/fieldcall/config", () => ({ getFieldcallConfig: h.config }));
vi.mock("@/lib/fieldcall/client", () => ({ getFieldcallPayload: h.getPayload }));
vi.mock("@/lib/fieldcall/import-store", () => ({
  findInspectionsByFcpJobIds: h.find,
  insertFieldcallInspection: h.insert,
  loadProfile: h.loadProfile,
  resolveInspector: h.resolveInspector,
  replacePhotoIssues: h.replaceIssues,
}));
vi.mock("@/lib/fieldcall/photo-retry", () => ({ retryFieldcallPhotos: h.retry }));
vi.mock("@/lib/fieldcall/photos", () => ({
  copyFieldcallPhotos: h.copy,
  createPhotoCopyDeps: h.copyDeps,
}));
vi.mock("@/lib/fieldcall/token-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/fieldcall/token-guard")>()),
  assertImportSchemas: h.assertSchemas,
}));
vi.mock("@/lib/prefill/run-store", () => ({ createRun: h.createRun }));
vi.mock("@/lib/prefill/run-prefill", () => ({ runPrefill: h.runPrefill }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: h.after,
}));

import { assertImportSchemas } from "@/lib/fieldcall/token-guard";
import { maxDuration, POST } from "../route";

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "  Mike@Example.TEST ",
  email_confirmed_at: "2026-01-01T00:00:00.000Z",
};
const DEFAULT = "33333333-3333-4333-8333-333333333333";
const ADMIN_ID = "55555555-5555-4555-8555-555555555555";
const OFFICE_ID = "66666666-6666-4666-8666-666666666666";
const PII = [
  "Pat Lopez",
  "pat@example.test",
  "mike@example.test",
  "4821 E Cactus Rd",
  "TESTTOKEN",
  "sk_live_",
];

const post = (body: unknown) =>
  new Request("http://localhost/api/fieldcall/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const full = (over?: Parameters<typeof fullPayload>[0]): FieldcallPayloadResult => ({
  kind: "full",
  payload: fullPayload(over),
  jobUrl: `https://fcp.example.test/jobs/${JOB_ID}`,
});

let spies: Array<ReturnType<typeof vi.spyOn>> = [];
const consoleText = () => JSON.stringify(spies.flatMap((s) => s.mock.calls));

const copiedBoth = [
  { key: ADEQ_KEYS.inletBaffle, status: "copied" },
  { key: ADEQ_KEYS.outletBaffle, status: "copied" },
];

beforeEach(() => {
  vi.clearAllMocks();
  __resetRateLimitForTests();
  h.getUser.mockResolvedValue({ data: { user: USER } });
  h.getUserRole.mockResolvedValue("office_staff");
  h.config.mockReturnValue({
    defaultInspectorId: DEFAULT,
    base: "https://fcp.example.test",
    mediaOrigin: "https://media.example.test",
  });
  h.getPayload.mockResolvedValue(full());
  h.find.mockResolvedValue([]);
  h.insert.mockResolvedValue("insp-new");
  h.loadProfile.mockResolvedValue({ fullName: "Mike Ruiz", email: "Mike@Example.test " });
  h.resolveInspector.mockImplementation(async (id: string) =>
    id === DEFAULT
      ? { id, fullName: "Daniel Endres" }
      : id === ADMIN_ID
        ? { id, fullName: "Alex Admin" }
        : null,
  );
  h.copyDeps.mockReturnValue({ deps: true });
  h.copy.mockResolvedValue(copiedBoth);
  h.replaceIssues.mockResolvedValue(undefined);
  h.createRun.mockResolvedValue("run-1");
  h.retry.mockResolvedValue({ copied: 0, already: 0, failed: [] });
  h.assertSchemas.mockImplementation(async () => {});
  spies = (["error", "warn", "info", "log"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
});
afterEach(() => {
  for (const s of spies) s.mockRestore();
});

describe("access", () => {
  it("401 signed out, 403 without a role; nothing is looked up", async () => {
    h.getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(401);
    h.getUser.mockResolvedValue({ data: { user: USER } });
    h.getUserRole.mockResolvedValue(null);
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(403);
    expect(h.find).not.toHaveBeenCalled();
    expect(h.getPayload).not.toHaveBeenCalled();
  });
  it("office_staff may import (default inspector used)", async () => {
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(201);
  });
  it("maxDuration is 300: the records lookup in after() has a 240 s budget and photo copies can be slow", () =>
    expect(maxDuration).toBe(300));
});

describe("request body: type and size are checked before parsing", () => {
  const raw = (body: string, headers: Record<string, string>) =>
    new Request("http://localhost/api/fieldcall/import", {
      method: "POST",
      body,
      headers: { "Content-Length": String(new TextEncoder().encode(body).length), ...headers },
    });
  const good = JSON.stringify({ jobId: JOB_ID });
  it.each([
    ["text/plain", "text/plain"],
    ["a form post", "application/x-www-form-urlencoded"],
    ["multipart", "multipart/form-data; boundary=x"],
  ])("415 for %s with a plain message and no lookups", async (_n, type) => {
    const res = await POST(raw(good, { "Content-Type": type }));
    expect(res.status).toBe(415);
    const json = await res.json();
    expect(json.code).toBe("unsupported_media_type");
    expect(json.error).toBe("That request wasn't sent as JSON. Reload the page and try again.");
    expect(h.find).not.toHaveBeenCalled();
    expect(h.getPayload).not.toHaveBeenCalled();
  });
  it("415 with no content type", async () => {
    const res = await POST(
      new Request("http://localhost/api/fieldcall/import", {
        method: "POST",
        body: good,
        headers: { "Content-Type": "" },
      }),
    );
    expect(res.status).toBe(415);
  });
  it("413 for a body over 10 KB, even when it would be valid JSON, and nothing is looked up", async () => {
    const big = JSON.stringify({ jobId: JOB_ID, pad: "x".repeat(10_300) });
    const res = await POST(raw(big, { "Content-Type": "application/json" }));
    expect(res.status).toBe(413);
    const json = await res.json();
    expect(json.code).toBe("payload_too_large");
    expect(json.error).toBe("That request is too big. Reload the page and try again.");
    expect(h.find).not.toHaveBeenCalled();
  });
  it("a false small Content-Length cannot sneak a big body through", async () => {
    const big = JSON.stringify({ jobId: JOB_ID, pad: "x".repeat(10_300) });
    const res = await POST(
      raw(big, { "Content-Type": "application/json", "Content-Length": "30" }),
    );
    expect([413, 400]).toContain(res.status);
    expect(h.find).not.toHaveBeenCalled();
  });
  it("application/json with a charset still works", async () => {
    const res = await POST(raw(good, { "Content-Type": "application/json; charset=utf-8" }));
    expect(res.status).toBe(201);
  });
  it("an unsupported type counts against the rate limit like any request, after the session check", async () => {
    h.getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(raw(good, { "Content-Type": "text/plain" }))).status).toBe(401);
  });
});

describe("request body", () => {
  it.each([
    ["missing jobId", {}],
    ["non-uuid jobId", { jobId: "JOB-123" }],
    ["extra key", { jobId: JOB_ID, role: "admin" }],
    ["non-uuid inspectorId", { jobId: JOB_ID, inspectorId: "daniel" }],
    ["invalid JSON", "{nope"],
  ])("400 for %s, with no detail echoed and no lookups", async (_n, body) => {
    const res = await POST(post(body));
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe("invalid_request");
    expect(JSON.stringify(json)).not.toMatch(/zod|expected|path|issues/i);
    expect(h.find).not.toHaveBeenCalled();
  });
});

describe("rate limits", () => {
  const TEXT = "Too many imports at once. Wait a minute and try again.";
  it("the 11th import request in a minute is 429 with the plain message, and nothing else runs", async () => {
    h.find.mockResolvedValue([
      { id: "insp-9", inspectorId: USER.id, status: "submitted", fcpJobId: JOB_ID },
    ]);
    for (let i = 0; i < 10; i++) expect((await POST(post({ jobId: JOB_ID }))).status).toBe(200);
    h.find.mockClear();
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.error).toBe(TEXT);
    expect(body.code).toBe("rate_limited");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(h.find).not.toHaveBeenCalled();
    expect(h.getPayload).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
  });
  it("is checked right after the session: a malformed body counts and is limited too", async () => {
    for (let i = 0; i < 10; i++) expect((await POST(post("nope"))).status).toBe(400);
    expect((await POST(post("nope"))).status).toBe(429);
  });
  it("is per user: someone else is not held back, and a signed-out or wrong-role caller never reaches it", async () => {
    for (let i = 0; i < 11; i++) await POST(post({ jobId: JOB_ID }));
    h.getUser.mockResolvedValue({ data: { user: { ...USER, id: "someone-else" } } });
    expect((await POST(post({ jobId: JOB_ID }))).status).not.toBe(429);
    h.getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(401);
  });
  it("a repeat POST for an existing draft schedules a photo retry only while the photo-retry limiter allows it", async () => {
    h.find.mockResolvedValue([
      { id: "insp-9", inspectorId: USER.id, status: "draft", fcpJobId: JOB_ID },
    ]);
    for (let i = 0; i < 10; i++)
      takeToken(`fieldcall-photos:${USER.id}`, { max: 10, windowMs: 60_000 });
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ existing: true, inspectionId: "insp-9", status: "draft" });
    expect(h.after).not.toHaveBeenCalled();
  });
  it("and it uses up the same allowance as the Retry photos button", async () => {
    h.find.mockResolvedValue([
      { id: "insp-9", inspectorId: USER.id, status: "draft", fcpJobId: JOB_ID },
    ]);
    await POST(post({ jobId: JOB_ID }));
    expect(h.after).toHaveBeenCalledTimes(1);
    let left = 0;
    while (takeToken(`fieldcall-photos:${USER.id}`, { max: 10, windowMs: 60_000 }).ok) left += 1;
    expect(left).toBe(9);
  });
});

describe("a job that was already imported", () => {
  const link = (inspectorId: string, status = "draft") => [
    { id: "insp-9", inspectorId, status, fcpJobId: JOB_ID, fcpJobNumber: null, importIssues: [] },
  ];
  it("own draft: 200 existing, photos retried afterwards, no FieldCall call before answering", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.find.mockResolvedValue(link(USER.id));
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ existing: true, inspectionId: "insp-9", status: "draft" });
    expect(h.getPayload).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.after).toHaveBeenCalledTimes(1);
    await h.after.mock.calls[0][0]();
    expect(h.retry).toHaveBeenCalledWith({
      id: "insp-9",
      fcpJobId: JOB_ID,
      fcpJobNumber: null,
      importIssues: [],
    });
  });
  it("passes the stored 'still copying' markers and job number to the retry so they get settled", async () => {
    const markers = [
      { kind: "photo", key: "inlet-baffle", reason: "still_copying", at: "2026-12-01T09:00:00Z" },
    ];
    h.find.mockResolvedValue([
      {
        id: "insp-9",
        inspectorId: USER.id,
        status: "draft",
        fcpJobId: JOB_ID,
        fcpJobNumber: "J260176",
        importIssues: markers,
      },
    ]);
    await POST(post({ jobId: JOB_ID }));
    await h.after.mock.calls[0][0]();
    expect(h.retry).toHaveBeenCalledWith({
      id: "insp-9",
      fcpJobId: JOB_ID,
      fcpJobNumber: "J260176",
      importIssues: markers,
    });
  });
  it("a failing retry is logged by class only and never breaks anything", async () => {
    h.find.mockResolvedValue(link("someone-else"));
    h.retry.mockRejectedValue(new TypeError("Pat Lopez TESTTOKEN"));
    await POST(post({ jobId: JOB_ID }));
    await expect(h.after.mock.calls[0][0]()).resolves.toBeUndefined();
    expect(consoleText()).toContain("TypeError");
    for (const w of PII) expect(consoleText()).not.toContain(w);
  });
  it("submitted: 200, no photo work", async () => {
    h.find.mockResolvedValue(link(USER.id, "submitted"));
    const res = await POST(post({ jobId: JOB_ID }));
    expect(await res.json()).toEqual({
      existing: true,
      inspectionId: "insp-9",
      status: "submitted",
    });
    expect(h.after).not.toHaveBeenCalled();
  });
  it("another inspector's draft for a field tech: 409, no id, no FieldCall call, no photo work", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.find.mockResolvedValue(link("someone-else"));
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("already_imported");
    expect(JSON.stringify(json)).not.toContain("insp-9");
    expect(h.getPayload).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
    expect(h.retry).not.toHaveBeenCalled();
  });
  it("office_staff can open another inspector's draft", async () => {
    h.find.mockResolvedValue(link("someone-else"));
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(200);
  });
});

describe("inspector of record", () => {
  it("office without an id and no default configured: 422 inspector_required, FieldCall not called", async () => {
    h.config.mockReturnValue({ defaultInspectorId: null });
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("inspector_required");
    expect(h.getPayload).not.toHaveBeenCalled();
  });
  it("office with the default configured: the default is the inspector", async () => {
    await POST(post({ jobId: JOB_ID }));
    expect(h.insert.mock.calls[0][0].inspectorId).toBe(DEFAULT);
    expect(h.insert.mock.calls[0][0].formData.facilityInfo.inspectorName).toBe("Daniel Endres");
  });
  it("a requested office_staff profile that is not the default: 422 inspector_invalid, FieldCall not called", async () => {
    const res = await POST(post({ jobId: JOB_ID, inspectorId: OFFICE_ID }));
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe("inspector_invalid");
    expect(h.resolveInspector).toHaveBeenCalledWith(OFFICE_ID);
    expect(h.getPayload).not.toHaveBeenCalled();
  });
  describe("a default inspector that is not an admin or field_tech (or has no profile)", () => {
    beforeEach(() => {
      h.resolveInspector.mockResolvedValue(null);
    });
    it("office without an id: 422 with the plain message, nothing written, FieldCall not called", async () => {
      const res = await POST(post({ jobId: JOB_ID }));
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body.code).toBe("inspector_invalid");
      expect(body.error).toBe("The default inspector isn't set up correctly. Ask an admin.");
      expect(h.resolveInspector).toHaveBeenCalledWith(DEFAULT);
      expect(h.getPayload).not.toHaveBeenCalled();
      expect(h.insert).not.toHaveBeenCalled();
    });
    it("the same when the browser names the default id", async () => {
      const res = await POST(post({ jobId: JOB_ID, inspectorId: DEFAULT }));
      expect(res.status).toBe(422);
      expect((await res.json()).error).toBe(
        "The default inspector isn't set up correctly. Ask an admin.",
      );
    });
    it("logs one line naming the setting, not its value", async () => {
      await POST(post({ jobId: JOB_ID }));
      const lines = spies
        .flatMap((s) => s.mock.calls)
        .map((c) => String(c[0]))
        .filter((l) => l.includes("FIELDCALL_DEFAULT_INSPECTOR_ID"));
      expect(lines).toHaveLength(1);
      expect(consoleText()).not.toContain(DEFAULT);
    });
    it("another person named by id still gets the ordinary message", async () => {
      const res = await POST(post({ jobId: JOB_ID, inspectorId: OFFICE_ID }));
      expect((await res.json()).error).toBe("That person can't be the inspector of record.");
    });
  });
  it("a requested admin is used", async () => {
    await POST(post({ jobId: JOB_ID, inspectorId: ADMIN_ID }));
    expect(h.insert.mock.calls[0][0].inspectorId).toBe(ADMIN_ID);
  });
  it("a field tech naming someone else: 400, nothing looked up", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    const res = await POST(post({ jobId: JOB_ID, inspectorId: ADMIN_ID }));
    expect(res.status).toBe(400);
    expect(h.getPayload).not.toHaveBeenCalled();
  });
  it("a field tech is their own inspector, even when a default is configured", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    await POST(post({ jobId: JOB_ID }));
    expect(h.insert.mock.calls[0][0].inspectorId).toBe(USER.id);
    expect(h.insert.mock.calls[0][0].formData.facilityInfo.inspectorName).toBe("Mike Ruiz");
  });
});

describe("field tech scope", () => {
  it("not on the job in FieldCall: 403 not_on_job and nothing written", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.getUser.mockResolvedValue({ data: { user: { ...USER, email: "else@example.test" } } });
    h.loadProfile.mockResolvedValue({ fullName: "Mike Ruiz", email: "else@example.test" });
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("not_on_job");
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.copy).not.toHaveBeenCalled();
  });
  const MISMATCH =
    "Your sign-in email and your profile email don't match, so FieldCall jobs can't be matched to you. Ask an admin.";
  const refused = async () => {
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("email_mismatch");
    expect(body.error).toBe(MISMATCH);
    expect(h.getPayload).not.toHaveBeenCalled();
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.copy).not.toHaveBeenCalled();
  };
  it("session and profile email equal (ignoring case and spaces): imports", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.loadProfile.mockResolvedValue({ fullName: "Mike Ruiz", email: " MIKE@example.test" });
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(201);
  });
  it("the session email was changed (the profile still has the old one): refused", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.getUser.mockResolvedValue({ data: { user: { ...USER, email: "anna@example.test" } } });
    h.loadProfile.mockResolvedValue({ fullName: "Mike Ruiz", email: "mike@example.test" });
    await refused();
  });
  it("the profile email differs from the session's: refused", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.loadProfile.mockResolvedValue({ fullName: "Mike Ruiz", email: "else@example.test" });
    await refused();
  });
  it.each([
    ["no profile row", null],
    ["a null profile email", { fullName: "Mike Ruiz", email: null }],
    ["an empty profile email", { fullName: "Mike Ruiz", email: "  " }],
  ])("%s: refused", async (_n, profile) => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.loadProfile.mockResolvedValue(profile);
    await refused();
  });
  it.each([
    ["no email", { ...USER, email: undefined }],
    ["an empty email", { ...USER, email: "" }],
    ["an email that was never confirmed", { ...USER, email_confirmed_at: undefined }],
    ["an email with a null confirmation", { ...USER, email_confirmed_at: null }],
  ])("a field tech whose session has %s: refused, FieldCall not called, nothing written", async (_n, user) => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.getUser.mockResolvedValue({ data: { user } });
    await refused();
  });
  it("a tech whose emails match but who is not on the job: still 403 not_on_job", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.getUser.mockResolvedValue({ data: { user: { ...USER, email: "else@example.test" } } });
    h.loadProfile.mockResolvedValue({ fullName: "Mike Ruiz", email: "else@example.test" });
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("not_on_job");
    expect(h.insert).not.toHaveBeenCalled();
  });
  it("office staff and admins do not need an email on the session", async () => {
    h.getUser.mockResolvedValue({ data: { user: { id: USER.id } } });
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(201);
  });
  it("on the job (email compared ignoring case and spaces): imports, and never sets customer_email", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(201);
    expect(h.insert.mock.calls[0][0].customerEmail).toBeNull();
  });
  it("office import keeps the customer email", async () => {
    await POST(post({ jobId: JOB_ID }));
    expect(h.insert.mock.calls[0][0].customerEmail).toBe("pat@example.test");
  });
  it("office import records where the email came from, outside the 'filled' count", async () => {
    const body = await (await POST(post({ jobId: JOB_ID }))).json();
    const entry = h.insert.mock.calls[0][0].fieldProvenance.customerEmail;
    expect(entry).toMatchObject({
      source: "fieldcall",
      state: "prefilled",
      kind: "fill",
      value: "pat@example.test",
      recordId: "fcp-customer-email",
    });
    expect(fieldProvenanceSchema.safeParse({ customerEmail: entry }).success).toBe(true);
    const plan = mapFieldcallJob(full(), {
      inspectorName: "Daniel Endres",
      importerRole: "office_staff",
      now: "x",
    });
    expect(body.filled).toBe(countFilled(plan));
  });
  it("a field tech's import has no email and no entry for it", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    await POST(post({ jobId: JOB_ID }));
    expect(h.insert.mock.calls[0][0].fieldProvenance.customerEmail).toBeUndefined();
  });
  it("a job without a customer email has no entry either", async () => {
    h.getPayload.mockResolvedValue(full({ customer: { email: null } }));
    await POST(post({ jobId: JOB_ID }));
    expect(h.insert.mock.calls[0][0].customerEmail).toBeNull();
    expect(h.insert.mock.calls[0][0].fieldProvenance.customerEmail).toBeUndefined();
  });
});

describe("FieldCall failures write nothing", () => {
  it.each<[FieldcallErrorCode, number, string]>([
    ["not_configured", 503, "fieldcall_not_configured"],
    ["auth_failed", 502, "fieldcall_auth_failed"],
    ["rate_limited", 503, "fieldcall_rate_limited"],
    ["unavailable", 503, "fieldcall_unavailable"],
    ["bad_response", 502, "fieldcall_bad_response"],
    ["contract_mismatch", 502, "fieldcall_contract_mismatch"],
    ["not_found", 404, "fieldcall_job_not_found"],
    ["not_ready", 422, "not_importable"],
  ])("%s → %i %s", async (code, status, route) => {
    h.getPayload.mockRejectedValue(new FieldcallError(code));
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(route);
    expect(h.insert).not.toHaveBeenCalled();
  });
  it("an unexpected error is a 500 and nothing is inserted", async () => {
    h.getPayload.mockRejectedValue(new TypeError("Pat Lopez"));
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(500);
    expect(h.insert).not.toHaveBeenCalled();
    expect(consoleText()).not.toContain("Pat Lopez");
  });
});

describe("happy path", () => {
  it("inserts one draft with exactly the planned values", async () => {
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(201);
    expect(h.insert).toHaveBeenCalledTimes(1);
    const v = h.insert.mock.calls[0][0];
    expect(Object.keys(v).sort()).toEqual(
      [
        "apn",
        "customerEmail",
        "customerName",
        "facilityAddress",
        "facilityCity",
        "facilityCounty",
        "facilityName",
        "facilityZip",
        "fcpImportIssues",
        "fcpJobId",
        "fcpJobNumber",
        "fieldProvenance",
        "formData",
        "inspectorId",
        "status",
      ].sort(),
    );
    expect(v).toMatchObject({
      status: "draft",
      apn: null,
      customerName: null,
      facilityName: null,
      facilityCounty: null,
      fcpJobId: JOB_ID,
      fcpJobNumber: "J260176",
      facilityAddress: "4821 E Cactus Rd",
      facilityCity: "Scottsdale",
      facilityZip: "85254",
    });
    expect(v.formData.septicTank.tanks[0].inletBaffleCondition).toEqual([
      "present",
      "not_operational",
    ]);
    expect(v.fieldProvenance["septicTank.tanks.0.inletBaffleCondition"].source).toBe("fieldcall");
    expect(Array.isArray(v.fcpImportIssues)).toBe(true);
  });
  it("copies photos with the job's facts, records the results, starts the prefill run, and answers 201", async () => {
    const res = await POST(post({ jobId: JOB_ID }));
    const body = await res.json();
    const plan = mapFieldcallJob(full(), {
      inspectorName: "Daniel Endres",
      importerRole: "office_staff",
      now: "x",
    });
    expect(body).toEqual({
      inspectionId: "insp-new",
      existing: false,
      jobNumber: "J260176",
      filled: countFilled(plan),
      photos: { copied: 2, failed: 0 },
      issues: plan.issues.length,
      prefill: { status: "started", runId: "run-1" },
    });
    const [args] = h.copy.mock.calls[0];
    expect(args).toMatchObject({
      inspectionId: "insp-new",
      jobNumber: "J260176",
      inspectionDate: "2026-12-11",
      techShortNames: "Mike R.",
    });
    expect(args.targets.map((t: { key: string }) => t.key)).toEqual([
      ADEQ_KEYS.inletBaffle,
      ADEQ_KEYS.outletBaffle,
    ]);
    expect(h.replaceIssues).toHaveBeenCalledWith(
      "insp-new",
      copiedBoth,
      expect.any(String),
      new Map([
        [ADEQ_KEYS.inletBaffle, `fcp-item:${ITEM_IDS[ADEQ_KEYS.inletBaffle]}`],
        [ADEQ_KEYS.outletBaffle, `fcp-item:${ITEM_IDS[ADEQ_KEYS.outletBaffle]}`],
      ]),
    );
    expect(h.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        inspectionId: "insp-new",
        trigger: "fieldcall_import",
        createdBy: USER.id,
      }),
    );
    await h.after.mock.calls[0][0]();
    expect(h.runPrefill).toHaveBeenCalledWith("run-1");
  });
  it("the photo refetch asks FieldCall for one more payload and returns that photo", async () => {
    await POST(post({ jobId: JOB_ID }));
    const { refetchPhoto } = h.copyDeps.mock.calls[0][0];
    h.getPayload.mockClear();
    const photo = await refetchPhoto(ADEQ_KEYS.inletBaffle);
    expect(h.getPayload).toHaveBeenCalledWith(JOB_ID);
    expect(photo?.mediaId).toBe(MEDIA_INLET);
    expect(ITEM_IDS[ADEQ_KEYS.inletBaffle]).toBeTruthy();
    expect(MEDIA_OUTLET).toBeTruthy();
  });
  it("an unreadable address skips the prefill run with a reason, not an error", async () => {
    h.getPayload.mockResolvedValue(full({ property: { line1: null, apn: null } }));
    const body = await (await POST(post({ jobId: JOB_ID }))).json();
    expect(body.prefill).toEqual({ status: "skipped", reason: "address_unparseable" });
    expect(h.createRun).not.toHaveBeenCalled();
  });
  it("a prefill run that cannot be created is reported as failed; the draft stays", async () => {
    h.createRun.mockRejectedValue(
      Object.assign(new Error("Failed query params: Pat Lopez"), { cause: { code: "08006" } }),
    );
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(201);
    expect((await res.json()).prefill).toEqual({ status: "failed" });
    expect(consoleText()).toContain("db error scope=create_run");
    expect(consoleText()).not.toContain("Pat Lopez");
  });
});

describe("a import cut short still leaves a usable draft", () => {
  const STILL_COPYING = [ADEQ_KEYS.inletBaffle, ADEQ_KEYS.outletBaffle].map((key) => ({
    kind: "photo",
    key,
    reason: "still_copying",
    at: expect.any(String),
  }));
  it("the draft row is created already marked 'photos still copying', one issue per photo to copy", async () => {
    await POST(post({ jobId: JOB_ID }));
    expect(h.insert.mock.calls[0][0].fcpImportIssues).toEqual(
      expect.arrayContaining(STILL_COPYING),
    );
  });
  it("the lookup run is created before the photo copy starts, the draft row before both", async () => {
    await POST(post({ jobId: JOB_ID }));
    const [insertAt] = h.insert.mock.invocationCallOrder;
    const [runAt] = h.createRun.mock.invocationCallOrder;
    const [copyAt] = h.copy.mock.invocationCallOrder;
    expect(insertAt).toBeLessThan(runAt);
    expect(runAt).toBeLessThan(copyAt);
  });
  it("a function killed during the copy leaves the draft, a queued lookup and the retryable marker behind", async () => {
    h.copy.mockImplementation(() => new Promise(() => {})); // never settles: the function is killed here
    void POST(post({ jobId: JOB_ID }));
    await vi.waitFor(() => expect(h.copy).toHaveBeenCalled());
    expect(h.insert).toHaveBeenCalledTimes(1);
    expect(h.createRun).toHaveBeenCalledTimes(1);
    expect(h.insert.mock.calls[0][0].fcpImportIssues).toEqual(
      expect.arrayContaining(STILL_COPYING),
    );
  });
  it("a finished copy still reports only real problems: the marker is not counted", async () => {
    const body = await (await POST(post({ jobId: JOB_ID }))).json();
    expect(body.issues).toBe(
      h.insert.mock.calls[0][0].fcpImportIssues.filter(
        (i: { reason?: string }) => i.reason !== "still_copying",
      ).length,
    );
  });
  it("a job with no photos gets no marker", async () => {
    h.getPayload.mockResolvedValue(full());
    h.copy.mockClear();
    const noPhotos = full();
    if (noPhotos.kind === "full") {
      for (const a of Object.values(noPhotos.payload.onSite.answers)) {
        if (a && "photo" in a) (a as { photo: unknown }).photo = null;
      }
    }
    h.getPayload.mockResolvedValue(noPhotos);
    await POST(post({ jobId: JOB_ID }));
    expect(
      h.insert.mock.calls[0][0].fcpImportIssues.some(
        (i: { reason?: string }) => i.reason === "still_copying",
      ),
    ).toBe(false);
    expect(h.copy).not.toHaveBeenCalled();
  });
});

describe("photo trouble never loses the draft", () => {
  it("a throw in the photo copy: 201, both targets counted as failed, issues recorded", async () => {
    h.copy.mockRejectedValue(new Error("boom TESTTOKEN"));
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.photos).toEqual({ copied: 0, failed: 2 });
    const [, results] = h.replaceIssues.mock.calls[0];
    expect(results).toEqual([
      { key: ADEQ_KEYS.inletBaffle, status: "failed", reason: "store_failed" },
      { key: ADEQ_KEYS.outletBaffle, status: "failed", reason: "store_failed" },
    ]);
    expect(consoleText()).not.toContain("TESTTOKEN");
    expect(body.issues).toBeGreaterThanOrEqual(2);
  });
  it("one failed photo is counted and its reason reaches the stored issues", async () => {
    h.copy.mockResolvedValue([
      { key: ADEQ_KEYS.inletBaffle, status: "copied" },
      { key: ADEQ_KEYS.outletBaffle, status: "failed", reason: "heic_unsupported" },
    ]);
    const body = await (await POST(post({ jobId: JOB_ID }))).json();
    expect(body.photos).toEqual({ copied: 1, failed: 1 });
  });
  it("a failure while recording the issues is logged safely and does not change the answer", async () => {
    h.replaceIssues.mockRejectedValue(
      Object.assign(new Error("Failed query params: Pat Lopez"), { cause: { code: "40001" } }),
    );
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(201);
    expect(consoleText()).not.toContain("Pat Lopez");
  });
});

describe("a header-only (newer contract) job", () => {
  it("imports the header facts, records unsupported_contract and does no photo work", async () => {
    const f = fullPayload();
    h.getPayload.mockResolvedValue({
      kind: "header_only",
      header: f,
      contractVersion: 2,
      jobUrl: null,
    } satisfies FieldcallPayloadResult);
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(201);
    expect(
      h.insert.mock.calls[0][0].fcpImportIssues.map((i: { kind: string }) => i.kind),
    ).toContain("unsupported_contract");
    expect(h.copy).not.toHaveBeenCalled();
    expect((await res.json()).photos).toEqual({ copied: 0, failed: 0 });
  });
});

describe("safety guard", () => {
  it("the real schema check runs before the insert", async () => {
    const real = await vi.importActual<typeof import("@/lib/fieldcall/token-guard")>(
      "@/lib/fieldcall/token-guard",
    );
    h.assertSchemas.mockImplementation(real.assertImportSchemas);
    expect((await POST(post({ jobId: JOB_ID }))).status).toBe(201);
    expect(h.assertSchemas).toHaveBeenCalledTimes(1);
    expect(assertImportSchemas).toBe(h.assertSchemas);
  });
  it("a guard failure is a 500 with a safe log line and nothing inserted", async () => {
    h.assertSchemas.mockImplementation(() => {
      throw new Error("import_schema Pat Lopez");
    });
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("internal");
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.copy).not.toHaveBeenCalled();
    expect(consoleText()).toContain("[fieldcall-import] guard failed job=J260176");
    expect(consoleText()).not.toContain("Pat Lopez");
  });
});

describe("two people importing at once", () => {
  it("a unique violation answers with the winner's draft", async () => {
    h.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "insp-win", inspectorId: USER.id, status: "draft", fcpJobId: JOB_ID },
      ]);
    h.insert.mockRejectedValue(
      Object.assign(new Error("Failed query params: Pat Lopez"), {
        cause: { code: "23505", constraint_name: "uq_inspections_fcp_job_id" },
      }),
    );
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ existing: true, inspectionId: "insp-win", status: "draft" });
    expect(h.copy).not.toHaveBeenCalled();
    expect(h.createRun).not.toHaveBeenCalled();
  });
  it("the loser who may not open the winner's draft gets 409 without an id", async () => {
    h.getUserRole.mockResolvedValue("field_tech");
    h.find
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "insp-win", inspectorId: "someone-else", status: "draft", fcpJobId: JOB_ID },
      ]);
    h.insert.mockRejectedValue({ code: "23505" });
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).not.toContain("insp-win");
  });
  it("another database error is a 500 with only the safe log line", async () => {
    h.insert.mockRejectedValue(
      Object.assign(new Error("Failed query params: Pat Lopez 4821 E Cactus Rd"), {
        cause: { code: "08006" },
      }),
    );
    const res = await POST(post({ jobId: JOB_ID }));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("internal");
    expect(consoleText()).toContain("[fieldcall-import] db error scope=insert");
    for (const w of PII) expect(consoleText()).not.toContain(w);
  });
});

describe("logging", () => {
  it("the success path logs one summary line and no customer data", async () => {
    await POST(post({ jobId: JOB_ID }));
    expect(consoleText()).toMatch(
      /\[fieldcall-import\] imported job=J260176 filled=\d+ photos=2\/2 issues=\d+/,
    );
    for (const w of [...PII, "https://"]) expect(consoleText()).not.toContain(w);
    expect(TECH_ID).toBeTruthy();
  });
});
