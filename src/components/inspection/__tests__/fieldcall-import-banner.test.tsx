import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FieldcallImportIssue } from "@/types/fieldcall-import";

const { mockRefresh, mockSuccess, mockError, mockWarning } = vi.hoisted(() => ({
  mockWarning: vi.fn(),
  mockRefresh: vi.fn(),
  mockSuccess: vi.fn(),
  mockError: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mockRefresh, push: vi.fn() }) }));
vi.mock("sonner", () => ({
  toast: { success: mockSuccess, error: mockError, warning: mockWarning },
}));

import { FieldcallImportBanner } from "../fieldcall-import-banner";

const fetchMock = vi.fn();
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const at = "2026-12-01T10:00:00.000Z";
const ID = "0b9f1c52-7a8e-4a55-9a43-1d2f3e4a5b6c";
const issue = (over: Partial<FieldcallImportIssue>): FieldcallImportIssue => ({
  kind: "photo",
  at,
  ...over,
});

const base = {
  inspectionId: ID,
  jobNumber: "J260176",
  jobUrl: "https://fcp.example.test/jobs/x",
  issues: [],
  commentsCopied: false,
  readOnly: false,
};

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fetchMock.mockReset();
});

describe("FieldcallImportBanner", () => {
  it("renders nothing without issues or a comments note", () => {
    const { container } = render(<FieldcallImportBanner {...base} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows only the word-for-word note when comments were copied and nothing went wrong", () => {
    render(<FieldcallImportBanner {...base} commentsCopied />);
    const box = screen.getByRole("status");
    expect(box).toHaveTextContent("Imported from FieldCall J260176");
    expect(
      screen.getByText(
        "Flow test notes and Notable concerns were copied word-for-word from the tech. Read them before sending; they print on the report.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry photos" })).toBeNull();
  });

  it("lists one line per issue in plain English", () => {
    render(
      <FieldcallImportBanner
        {...base}
        issues={[
          issue({ key: "adeq.tank.outlet_baffle", reason: "heic_unsupported" }),
          issue({ kind: "override", reason: "Water source" }),
          issue({ kind: "missing_answer", key: "adeq.overall.water_source", reason: "value" }),
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([
      "Outlet baffle photo: HEIC photos aren't supported, upload a JPEG by hand",
      "Finished with an override in FieldCall. Left blank: Water source.",
      "Water source: not answered in FieldCall.",
    ]);
  });

  it("the title falls back when there is no job number", () => {
    render(
      <FieldcallImportBanner
        {...base}
        jobNumber={null}
        issues={[issue({ kind: "no_checklist" })]}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Imported from FieldCall");
  });

  it("links to the job only when the address is https, and opens it safely", () => {
    const { rerender } = render(
      <FieldcallImportBanner {...base} issues={[issue({ kind: "no_checklist" })]} />,
    );
    const link = screen.getByRole("link", { name: "Open job in FieldCall" });
    expect(link).toHaveAttribute("href", "https://fcp.example.test/jobs/x");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    for (const bad of [
      "javascript:alert(1)",
      "http://fcp.example.test/jobs/x",
      "//evil.test",
      null,
    ]) {
      rerender(
        <FieldcallImportBanner {...base} jobUrl={bad} issues={[issue({ kind: "no_checklist" })]} />,
      );
      expect(screen.queryByRole("link")).toBeNull();
    }
  });

  it("hostile issue text stays text", () => {
    render(
      <FieldcallImportBanner
        {...base}
        issues={[issue({ kind: "override", reason: "<img src=x onerror=alert(1)>" })]}
      />,
    );
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  describe("Retry photos", () => {
    it.each([
      "expired",
      "fetch_failed",
      "store_failed",
      "missing",
    ])("is offered for %s", (reason) => {
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason })]}
        />,
      );
      expect(screen.getByRole("button", { name: "Retry photos" })).toBeInTheDocument();
    });
    it.each([
      "heic_unsupported",
      "too_large",
      "rejected",
      "bad_url",
      "not_taken",
    ])("is not offered for %s", (reason) => {
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason })]}
        />,
      );
      expect(screen.queryByRole("button", { name: "Retry photos" })).toBeNull();
    });
    it("is not offered for a non-photo issue or when read-only", () => {
      const { rerender } = render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ kind: "override", reason: "expired" })]}
        />,
      );
      expect(screen.queryByRole("button", { name: "Retry photos" })).toBeNull();
      rerender(
        <FieldcallImportBanner
          {...base}
          readOnly
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "expired" })]}
        />,
      );
      expect(screen.queryByRole("button", { name: "Retry photos" })).toBeNull();
    });
    it("posts, says how many were copied and refreshes the page", async () => {
      fetchMock.mockResolvedValueOnce(reply(200, { copied: 2, already: 0, failed: [] }));
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "expired" })]}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Retry photos" }));
      expect(fetchMock).toHaveBeenCalledWith(`/api/inspections/${ID}/fieldcall/photos`, {
        method: "POST",
      });
      await waitFor(() => expect(mockSuccess).toHaveBeenCalledWith("2 photos copied."));
      expect(mockRefresh).toHaveBeenCalledTimes(1);
    });
    it("one photo is singular", async () => {
      fetchMock.mockResolvedValueOnce(reply(200, { copied: 1, already: 0, failed: [] }));
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "expired" })]}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Retry photos" }));
      await waitFor(() => expect(mockSuccess).toHaveBeenCalledWith("1 photo copied."));
    });
    it("nothing new copied but some still failing: says so and still refreshes", async () => {
      fetchMock.mockResolvedValueOnce(
        reply(200, {
          copied: 0,
          already: 0,
          failed: [{ key: "adeq.tank.inlet_baffle", reason: "fetch_failed" }],
        }),
      );
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "fetch_failed" })]}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Retry photos" }));
      await waitFor(() =>
        expect(mockError).toHaveBeenCalledWith(
          "1 photo could not be copied: Inlet baffle: it couldn't be downloaded.",
        ),
      );
      expect(mockRefresh).toHaveBeenCalled();
    });
    it("one copied and one that can't be: both are said, with the real reason", async () => {
      fetchMock.mockResolvedValueOnce(
        reply(200, {
          copied: 1,
          already: 0,
          failed: [{ key: "adeq.tank.outlet_baffle", reason: "gone" }],
        }),
      );
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "still_copying" })]}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Retry photos" }));
      await waitFor(() =>
        expect(mockWarning).toHaveBeenCalledWith(
          "1 photo copied, 1 could not be copied: Outlet baffle: it isn't available in FieldCall any more.",
        ),
      );
      expect(mockRefresh).toHaveBeenCalled();
    });
    it("shows the server's sentence on an error and does not refresh", async () => {
      fetchMock.mockResolvedValueOnce(
        reply(503, {
          error:
            "FieldCall isn't answering right now. Try again in a minute, or create a blank inspection.",
          code: "fieldcall_unavailable",
        }),
      );
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "expired" })]}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Retry photos" }));
      await waitFor(() =>
        expect(mockError).toHaveBeenCalledWith(
          "FieldCall isn't answering right now. Try again in a minute, or create a blank inspection.",
        ),
      );
      expect(mockRefresh).not.toHaveBeenCalled();
    });
    it("a network failure says to try again", async () => {
      fetchMock.mockRejectedValueOnce(new Error("x"));
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "expired" })]}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Retry photos" }));
      await waitFor(() =>
        expect(mockError).toHaveBeenCalledWith("Couldn't reach the server. Try again."),
      );
    });
    it("is disabled while it runs, so a double click sends one request", async () => {
      fetchMock.mockReturnValueOnce(new Promise(() => {}));
      render(
        <FieldcallImportBanner
          {...base}
          issues={[issue({ key: "adeq.tank.inlet_baffle", reason: "expired" })]}
        />,
      );
      await userEvent.setup().dblClick(screen.getByRole("button", { name: "Retry photos" }));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: /Retrying/ })).toBeDisabled();
    });
  });
});
