import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ getUser: vi.fn(), getUserRole: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn().mockResolvedValue({ auth: { getUser: m.getUser } }),
}));
vi.mock("@/lib/supabase/auth-helpers", () => ({ getUserRole: m.getUserRole }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    m.redirect(to);
    throw new Error("NEXT_REDIRECT");
  },
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../new-inspection-client", () => ({ NewInspectionClient: () => null }));

import NewInspectionPage from "../page";

beforeEach(() => vi.clearAllMocks());

describe("New Inspection page (server)", () => {
  it("sends a signed-out visitor to /login", async () => {
    m.getUser.mockResolvedValue({ data: { user: null } });
    await expect(NewInspectionPage()).rejects.toThrow("NEXT_REDIRECT");
    expect(m.redirect).toHaveBeenCalledWith("/login");
  });
  it.each([
    "admin",
    "office_staff",
    "field_tech",
    null,
  ])("passes the session's role %s to the client", async (role) => {
    m.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    m.getUserRole.mockResolvedValue(role);
    const element = await NewInspectionPage();
    expect(element.props).toEqual({ role });
  });
});
