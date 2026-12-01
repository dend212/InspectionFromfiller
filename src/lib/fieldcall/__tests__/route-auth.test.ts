import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUser, getUserRole } = vi.hoisted(() => ({ getUser: vi.fn(), getUserRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({ auth: { getUser } })),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ getUserRole }));

import { fieldTechEmail, requireFieldcallImporter } from "../route-auth";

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

describe("fieldTechEmail (session email AND profile email must agree)", () => {
  const user = { email: " Mike@Example.test ", email_confirmed_at: "2026-01-01T00:00:00Z" };
  it("equal after trimming and lower-casing: that address", () => {
    expect(fieldTechEmail(user, "MIKE@example.TEST ")).toBe("mike@example.test");
  });
  it.each([
    ["differs", user, "other@example.test"],
    ["profile null", user, null],
    ["profile empty", user, "   "],
    ["session unconfirmed", { ...user, email_confirmed_at: null }, "mike@example.test"],
    ["session has no email", { ...user, email: undefined }, "mike@example.test"],
  ])("%s: null", (_n, u, profileEmail) => {
    expect(fieldTechEmail(u as Parameters<typeof fieldTechEmail>[0], profileEmail)).toBeNull();
  });
});
