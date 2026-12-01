import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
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
  it("polls pending status and offers retry when it becomes stale", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T16:20:00Z"));
    refresh.mockClear();
    const { container } = render(<FieldcallReportStatus {...props} status="pending" />);
    expect(screen.getByText("FieldCall: updating...")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(refresh).toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(115000);
    });
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    const calls = refresh.mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(refresh).toHaveBeenCalledTimes(calls);
    expect(container.textContent).not.toMatch(/[—–]/);
    vi.useRealTimers();
  });
  it("hides retry from users without access and explains oversized PDFs", () => {
    const { rerender } = render(
      <FieldcallReportStatus {...props} status="failed" canRetry={false} error="unavailable" />,
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    rerender(<FieldcallReportStatus {...props} status="done" error="pdf_too_large" />);
    expect(screen.getByText(/PDF was too big/)).toBeInTheDocument();
  });
  it.each([
    ["not_configured", "connection isn't set up"],
    ["auth_failed", "rejected the connection key"],
    ["not_found", "no longer accepts this job"],
    ["not_ready:job_cancelled", "not a finished ADEQ job"],
    ["rejected:hash_mismatch", "could not verify the PDF"],
    ["storage_error", "isn't answering"],
    ["pdf_unavailable", "finalized PDF is missing"],
    ["pdf_changed", "report was changed"],
    ["other", "unexpected error"],
  ])("explains failure %s", (error, text) => {
    const { container } = render(
      <FieldcallReportStatus {...props} status="failed" error={error} />,
    );
    expect(container).toHaveTextContent(text);
    expect(container.textContent).not.toMatch(/[—–]/);
  });
  it("does not claim a superseded retry succeeded or that the report changed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ status: "superseded" }) }),
    );
    render(<FieldcallReportStatus {...props} status="failed" />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "The FieldCall status changed during the update. Refresh to see the current status.",
      ),
    );
  });
});
