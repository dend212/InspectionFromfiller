import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  select: vi.fn(),
  access: vi.fn(),
  sign: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: m.getUser } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ createSignedUploadUrl: m.sign }) },
  }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ checkJobAccess: m.access }));
vi.mock("@/lib/db", () => {
  const chain = {
    from: vi.fn(() => chain),
    where: vi.fn(() => chain),
    limit: vi.fn(() => m.select()),
  };
  return { db: { select: vi.fn(() => chain) } };
});
vi.mock("@/lib/db/schema", () => ({
  jobs: { id: "id", assignees: "assignees" },
  jobChecklistItems: { id: "id", jobId: "job_id" },
}));
vi.mock("drizzle-orm", () => ({ and: vi.fn(), eq: vi.fn() }));

import { POST } from "../route";

const JOB = "11111111-1111-4111-8111-111111111111";
const ITEM = "33333333-3333-4333-8333-333333333333";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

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
  // first select: the job; second (checklist item): found
  m.select.mockResolvedValueOnce([{ assignees: [] }]).mockResolvedValue([{ id: ITEM }]);
  m.sign.mockResolvedValue({ data: { signedUrl: "https://s.example/u", token: "t" }, error: null });
});

describe("POST /api/jobs/[id]/media/upload-url: the path the browser gets", () => {
  it.each([
    ["IMG_0001.JPG", "jpg"],
    ["photo.jpeg", "jpeg"],
    ["IMG.HEIC", "heic"],
    ["a.b.c.png", "png"],
  ])("general photo %s keeps its extension (%s)", async (fileName, ext) => {
    const res = await call({ fileName, bucket: "general" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.storagePath).toMatch(new RegExp(`^jobs/${JOB}/general/${UUID.source}\\.${ext}$`));
    expect(m.sign).toHaveBeenCalledWith(body.storagePath);
  });
  it("checklist item photo path: jobs/<job>/items/<item>/<uuid>.<ext>", async () => {
    const res = await call({ fileName: "x.png", bucket: "checklist_item", checklistItemId: ITEM });
    expect(res.status).toBe(200);
    expect((await res.json()).storagePath).toMatch(
      new RegExp(`^jobs/${JOB}/items/${ITEM}/${UUID.source}\\.png$`),
    );
  });
  it("video: a path and no signed URL, extension kept (mov)", async () => {
    const res = await call({ fileName: "clip.MOV", bucket: "general", mediaType: "video" });
    const body = await res.json();
    expect(body.storagePath).toMatch(new RegExp(`^jobs/${JOB}/general/${UUID.source}\\.mov$`));
    expect(body.signedUrl).toBeUndefined();
    expect(m.sign).not.toHaveBeenCalled();
  });
  it.each([
    ["x.jpg/../../reports/y", "photo", "jpg"],
    ["x./reports/y", "photo", "jpg"],
    // the text after the last dot is a plain, harmless extension: the slashes before it never reach the path
    ["photo.jpg/../../../reports/z.pdf", "photo", "pdf"],
    ["clip.mp4/../../x", "video", "mp4"],
    ["weird.é", "photo", "jpg"],
    ["noextension", "photo", "jpg"],
    ["trailingdot.", "video", "mp4"],
    ["a.%2e%2e", "photo", "jpg"],
    ["a.toolongextension", "photo", "jpg"],
  ])("a hostile file name %j gives a safe path with the fallback extension", async (fileName, mediaType, ext) => {
    const res = await call({ fileName, bucket: "general", mediaType });
    expect(res.status).toBe(200);
    const { storagePath } = await res.json();
    expect(storagePath).toMatch(new RegExp(`^jobs/${JOB}/general/${UUID.source}\\.${ext}$`));
    expect(storagePath).not.toContain("..");
    expect(storagePath).not.toContain("reports");
    if (mediaType === "photo") expect(m.sign).toHaveBeenCalledWith(storagePath);
  });
  it("hostile name on a checklist item upload stays inside the item folder", async () => {
    const res = await call({
      fileName: "x.jpg/../../../../reports/y",
      bucket: "checklist_item",
      checklistItemId: ITEM,
    });
    expect((await res.json()).storagePath).toMatch(
      new RegExp(`^jobs/${JOB}/items/${ITEM}/${UUID.source}\\.jpg$`),
    );
  });
});

describe("POST /api/jobs/[id]/media/upload-url: what still works as before", () => {
  it("401 signed out, 404 unknown job, 403 not assigned, 400 for missing or bad fields", async () => {
    m.getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await call({ fileName: "a.jpg", bucket: "general" })).status).toBe(401);
    m.select.mockReset();
    m.select.mockResolvedValueOnce([]);
    expect((await call({ fileName: "a.jpg", bucket: "general" })).status).toBe(404);
    m.select.mockResolvedValueOnce([{ assignees: ["x"] }]);
    m.access.mockResolvedValueOnce({ allowed: false, role: "field_tech" });
    expect((await call({ fileName: "a.jpg", bucket: "general" })).status).toBe(403);
    m.select.mockResolvedValue([{ assignees: [] }]);
    expect((await call({ bucket: "general" })).status).toBe(400);
    expect((await call({ fileName: "a.jpg", bucket: "other" })).status).toBe(400);
    expect((await call({ fileName: "a.jpg", bucket: "general", mediaType: "audio" })).status).toBe(
      400,
    );
    expect((await call({ fileName: "a.jpg", bucket: "checklist_item" })).status).toBe(400);
    expect(m.sign).not.toHaveBeenCalled();
  });
});
