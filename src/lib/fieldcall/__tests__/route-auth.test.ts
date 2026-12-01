import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUser, getUserRole } = vi.hoisted(() => ({ getUser: vi.fn(), getUserRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({ auth: { getUser } })),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ getUserRole }));

import { requireFieldcallImporter } from "../route-auth";

beforeEach(() => vi.clearAllMocks());

describe("requireFieldcallImporter", () => {
  it("401 without a user, and never reads the role", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const r = await requireFieldcallImporter();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(401);
    expect(getUserRole).not.toHaveBeenCalled();
  });
  it.each([null, "intern", ""])("403 for role %j", async (role) => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    getUserRole.mockResolvedValue(role);
    const r = await requireFieldcallImporter();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(403);
  });
  it.each(["admin", "office_staff", "field_tech"])("allows %s", async (role) => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    getUserRole.mockResolvedValue(role);
    const r = await requireFieldcallImporter();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.role).toBe(role);
      expect(r.user.id).toBe("u1");
    }
  });
});
