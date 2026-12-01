import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/review/return-dialog", () => ({ ReturnDialog: () => null }));
vi.mock("@/components/review/finalize-dialog", () => ({ FinalizeDialog: () => null }));
vi.mock("@/components/dashboard/send-email-dialog", () => ({ SendEmailDialog: () => null }));

import { ReviewActions } from "../review-actions";

it("omits FieldCall status on a report with no linked job", () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  render(
    <ReviewActions
      inspectionId="id"
      status="completed"
      onStatusChange={vi.fn()}
      fcpReportSyncStatus="done"
    />,
  );
  expect(screen.queryByText(/FieldCall: report marked sent/)).toBeNull();
});
