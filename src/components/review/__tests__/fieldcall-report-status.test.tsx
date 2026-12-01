import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { FieldcallReportStatus } from "../fieldcall-report-status";

const props = {
  inspectionId: "id",
  error: null,
  updatedAt: "2026-12-12T16:20:00Z",
  canRetry: true,
};
describe("FieldCall report status", () => {
  it("renders nothing before a send and reports success", () => {
    const { container, rerender } = render(<FieldcallReportStatus {...props} status={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<FieldcallReportStatus {...props} status="done" />);
    expect(screen.getByText(/FieldCall: report marked sent/)).toHaveTextContent("Dec 12, 9:20 AM");
  });
  it("offers retry on failure and refreshes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: "done" }) }),
    );
    render(<FieldcallReportStatus {...props} status="failed" error="pdf_changed" />);
    expect(screen.getByText(/report was changed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
