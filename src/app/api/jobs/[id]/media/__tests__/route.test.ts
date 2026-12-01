import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  select: vi.fn(),
  access: vi.fn(),
  values: vi.fn(),
  activity: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: m.getUser } }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ checkJobAccess: m.access }));
vi.mock("@/lib/jobs/activity", () => ({ logJobActivity: m.activity }));
vi.mock("@/lib/db", () => {
  const chain = {
    from: vi.fn(() => chain),
    where: vi.fn(() => chain),
    limit: vi.fn(() => m.select()),
  };
  const insert = {
    values: (v: unknown) => {
      m.values(v);
      return { returning: () => Promise.resolve([{ id: "media-1", ...(v as object) }]) };
    },
  };
  return { db: { select: vi.fn(() => chain), insert: vi.fn(() => insert) } };
});
vi.mock("@/lib/db/schema", () => ({
  jobs: { id: "id", assignees: "assignees" },
  jobChecklistItems: { id: "id", jobId: "job_id" },
  jobMedia: {},
}));
vi.mock("drizzle-orm", () => ({ and: vi.fn(), eq: vi.fn() }));

import { POST } from "../route";

const JOB = "11111111-1111-4111-8111-111111111111";
const OTHER_JOB = "22222222-2222-4222-8222-222222222222";
const ITEM = "33333333-3333-4333-8333-333333333333";
const FILE = "44444444-4444-4444-8444-444444444444";

const call = (body: unknown) =>
  POST(
    new Request("http://localhost/x", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: JOB }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  m.access.mockResolvedValue({ allowed: true, role: "field_tech" });
  m.select.mockResolvedValueOnce([{ assignees: [] }]).mockResolvedValue([{ id: ITEM }]);
  m.activity.mockResolvedValue(undefined);
});

describe("POST /api/jobs/[id]/media: the paths the uploader really sends are accepted", () => {
  it.each([
    ["general photo", { bucket: "general", type: "photo" }, `jobs/${JOB}/general/${FILE}.jpg`],
    ["general video", { bucket: "general", type: "video" }, `jobs/${JOB}/general/${FILE}.mp4`],
    ["a phone's HEIC", { bucket: "general" }, `jobs/${JOB}/general/${FILE}.heic`],
    [
      "checklist item photo",
      { bucket: "checklist_item", checklistItemId: ITEM, type: "photo" },
      `jobs/${JOB}/items/${ITEM}/${FILE}.png`,
    ],
    [
      "checklist item video",
      { bucket: "checklist_item", checklistItemId: ITEM, type: "video" },
      `jobs/${JOB}/items/${ITEM}/${FILE}.mov`,
    ],
  ])("%s", async (_n, extra, storagePath) => {
    const res = await call({ storagePath, ...extra });
    expect(res.status).toBe(200);
    expect(m.values).toHaveBeenCalledWith(expect.objectContaining({ jobId: JOB, storagePath }));
  });
});

describe("POST /api/jobs/[id]/media: a path outside this job's own folder is refused", () => {
  it.each([
    ["the finalized reports folder", `reports/${JOB}/report.pdf`, "general"],
    ["another job's folder", `jobs/${OTHER_JOB}/general/${FILE}.jpg`, "general"],
    ["another job via traversal", `jobs/${JOB}/../${OTHER_JOB}/general/${FILE}.jpg`, "general"],
    ["an inspection's photo", `${OTHER_JOB}/photo/${FILE}.jpg`, "general"],
    ["traversal to reports", `jobs/${JOB}/general/../../../reports/x/report.pdf`, "general"],
    ["a backslash", `jobs/${JOB}\\general\\${FILE}.jpg`, "general"],
    ["an encoded dot", `jobs/${JOB}/general/%2e%2e/${FILE}.jpg`, "general"],
    ["a file name that is not generated", `jobs/${JOB}/general/passwd.pdf`, "general"],
    ["the wrong bucket folder", `jobs/${JOB}/items/${ITEM}/${FILE}.jpg`, "general"],
    ["an empty string", "", "general"],
  ])("%s: 400, nothing saved", async (_n, storagePath, bucket) => {
    const res = await call({ storagePath, bucket });
    expect(res.status).toBe(400);
    expect(m.values).not.toHaveBeenCalled();
    expect(m.activity).not.toHaveBeenCalled();
  });
  it("the refusal is a plain sentence that mentions no internals, and the reason goes to the server log", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await call({ storagePath: "reports/other/x.jpg", bucket: "general" });
    expect(res.status).toBe(400);
    const { error } = await res.json();
    expect(error).toBe("That upload could not be saved. Reload the page and try again.");
    expect(error).not.toMatch(/storagePath/i);
    expect(warn.mock.calls.flat().join(" ")).toContain("storagePath is not valid for this job");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("reports/other");
    warn.mockRestore();
  });
  it("a checklist item path for another item is refused", async () => {
    const res = await call({
      storagePath: `jobs/${JOB}/items/${OTHER_JOB}/${FILE}.jpg`,
      bucket: "checklist_item",
      checklistItemId: ITEM,
    });
    expect(res.status).toBe(400);
    expect(m.values).not.toHaveBeenCalled();
  });
  it("non-string and missing paths stay 400", async () => {
    expect((await call({ bucket: "general" })).status).toBe(400);
    expect((await call({ storagePath: 5, bucket: "general" })).status).toBe(400);
    expect(
      (await call({ storagePath: [`jobs/${JOB}/general/${FILE}.jpg`], bucket: "general" })).status,
    ).toBe(400);
  });
  it("the other checks are unchanged: 401, 403, bucket, type", async () => {
    m.getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await call({ storagePath: "x", bucket: "general" })).status).toBe(401);
    m.select.mockResolvedValueOnce([{ assignees: ["x"] }]);
    m.access.mockResolvedValueOnce({ allowed: false, role: "field_tech" });
    expect((await call({ storagePath: "x", bucket: "general" })).status).toBe(403);
    m.select.mockResolvedValue([{ assignees: [] }]);
    expect(
      (await call({ storagePath: `jobs/${JOB}/general/${FILE}.jpg`, bucket: "other" })).status,
    ).toBe(400);
    expect(
      (
        await call({
          storagePath: `jobs/${JOB}/general/${FILE}.jpg`,
          bucket: "general",
          type: "audio",
        })
      ).status,
    ).toBe(400);
  });
});
