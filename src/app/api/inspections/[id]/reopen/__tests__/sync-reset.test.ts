import { expect, it, vi } from "vitest";

const { set } = vi.hoisted(() => ({ set: vi.fn().mockReturnThis() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "user" } } }),
      getSession: async () => ({
        data: {
          session: {
            access_token: `x.${Buffer.from(JSON.stringify({ user_role: "admin" })).toString("base64")}.x`,
          },
        },
      }),
    },
  }),
}));
vi.mock("@/lib/db", () => ({
  db: { update: () => ({ set, where: () => ({ returning: async () => [{ id: "id" }] }) }) },
}));
vi.mock("@/lib/db/schema", () => ({ inspections: { id: "id", status: "status" } }));
vi.mock("drizzle-orm", () => ({ eq: vi.fn(), and: vi.fn(), or: vi.fn() }));

import { POST } from "../route";

it("clears FieldCall report sync fields on reopen", async () => {
  await POST(new Request("http://localhost"), { params: Promise.resolve({ id: "id" }) });
  expect(set).toHaveBeenCalledWith(
    expect.objectContaining({
      fcpReportSyncStatus: null,
      fcpReportSyncError: null,
      fcpReportSyncUpdatedAt: null,
    }),
  );
});
