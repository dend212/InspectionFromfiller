import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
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
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () =>
          Object.assign(Promise.resolve([]), {
            limit: async () => [
              {
                id: "id",
                status: "completed",
                fcpJobId: null,
                fcpReportSyncStatus: "done",
                fcpReportSyncUpdatedAt: null,
              },
            ],
          }),
      }),
    }),
  },
}));
vi.mock("@/components/review/return-dialog", () => ({ ReturnDialog: () => null }));
vi.mock("@/components/review/finalize-dialog", () => ({ FinalizeDialog: () => null }));
vi.mock("@/components/dashboard/send-email-dialog", () => ({ SendEmailDialog: () => null }));
vi.mock("@/components/review/review-editor", async () => {
  const { ReviewActions } = await import("@/components/review/review-actions");
  return {
    ReviewEditor: ({
      inspection,
    }: {
      inspection: {
        id: string;
        status: string;
        fcpJobId: string | null;
        fcpReportSyncStatus: "done" | null;
      };
    }) => (
      <ReviewActions
        inspectionId={inspection.id}
        status={inspection.status}
        fcpJobId={inspection.fcpJobId}
        fcpReportSyncStatus={inspection.fcpReportSyncStatus}
        onStatusChange={() => {}}
      />
    ),
  };
});

import Page from "../page";

it("does not display FieldCall status on the server page for an unlinked report", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  render(await Page({ params: Promise.resolve({ id: "id" }) }));
  expect(screen.queryByText(/FieldCall: report marked sent/)).toBeNull();
});
