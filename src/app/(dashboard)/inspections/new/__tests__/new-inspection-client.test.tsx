import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockPush } = vi.hoisted(() => ({ mockPush: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));

import { Toaster } from "@/components/ui/sonner";
import { NewInspectionClient } from "../new-inspection-client";

const fetchMock = vi.fn();
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const JOBS = {
  jobs: [
    {
      id: "JOB-AbCdEfGhIjKlMnOp",
      serialId: 4696,
      street: "100 E Example Rd",
      city: "Cave Creek",
      scheduledDate: "2026-10-06",
      subStatus: null,
      teamFirstNames: ["Sam"],
      existing: null,
    },
  ],
  fetchedAt: "2026-10-12T17:04:05.000Z",
  role: "field_tech",
  currentUserFirstName: "Sam",
};

beforeAll(() => {
  // sonner reads prefers-color-scheme; jsdom has no matchMedia
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fetchMock.mockReset();
});

const renderPage = (role: "admin" | "field_tech" | "office_staff" | null = "field_tech") =>
  render(
    <>
      <NewInspectionClient role={role} />
      <Toaster />
    </>,
  );

describe("NewInspectionClient", () => {
  it("field tech sees all three buttons and nothing is fetched on load", () => {
    renderPage("field_tech");
    expect(screen.getByRole("button", { name: "Create New Inspection" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Import from FieldCall" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Import from Workiz (legacy)" })).toBeEnabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("admin sees all three buttons", () => {
    renderPage("admin");
    expect(screen.getByRole("button", { name: "Create New Inspection" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import from FieldCall" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import from Workiz (legacy)" })).toBeInTheDocument();
  });

  it("office staff: no blank create, no Workiz, only the FieldCall import and its own subtitle", () => {
    renderPage("office_staff");
    expect(screen.queryByRole("button", { name: "Create New Inspection" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Workiz/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Import from FieldCall" })).toBeInTheDocument();
    expect(screen.getByText("Import a finished ADEQ job from FieldCall.")).toBeInTheDocument();
    expect(screen.queryByText("Start a new septic system inspection report.")).toBeNull();
  });

  it("a user with no role keeps only the blank button (the server refuses the rest anyway)", () => {
    renderPage(null);
    expect(screen.getByRole("button", { name: "Create New Inspection" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Import from/ })).toBeNull();
  });

  it("a FieldCall error for office staff leaves out the blank-inspection hint", async () => {
    const user = userEvent.setup();
    renderPage("office_staff");
    fetchMock.mockResolvedValueOnce(reply(503, { error: "x", code: "fieldcall_unavailable" }));
    await user.click(screen.getByRole("button", { name: "Import from FieldCall" }));
    expect(await screen.findByText(/isn't answering right now/)).toBeInTheDocument();
    expect(screen.queryByText(/start a blank inspection/)).toBeNull();
  });

  it("while a FieldCall import runs, Create New Inspection and the Workiz button are disabled", async () => {
    const user = userEvent.setup();
    renderPage("admin");
    fetchMock.mockResolvedValueOnce(
      reply(200, {
        jobs: [
          {
            jobId: "3f6ce4db-2fbc-4607-8cb6-69030e616d6b",
            jobNumber: "J260176",
            status: "complete",
            inspectionDate: "2026-12-11",
            street: "4821 E Cactus Rd",
            city: "Scottsdale",
            techShortNames: [],
            onSite: {
              checklist: "none",
              requiredTotal: 0,
              requiredDone: 0,
              photos: 0,
              finishedWithOverride: false,
            },
            existing: null,
            meIsOnJob: true,
          },
        ],
        fetchedAt: "x",
        role: "admin",
        inspectors: [{ id: "33333333-3333-4333-8333-333333333333", fullName: "Daniel Endres" }],
        defaultInspectorId: "33333333-3333-4333-8333-333333333333",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Import from FieldCall" }));
    await user.click(
      await screen.findByRole("button", { name: /^Start import of FieldCall job J260176/ }),
    );
    fetchMock.mockReturnValueOnce(new Promise(() => {}));
    await user.click(screen.getByRole("button", { name: /^Import FieldCall job J260176/ }));
    expect(screen.getByRole("button", { name: "Create New Inspection" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import from Workiz (legacy)" })).toBeDisabled();
  });

  it("Create New Inspection still POSTs /api/inspections and routes to the edit page", async () => {
    fetchMock.mockResolvedValueOnce(reply(201, { id: "insp-1" }));
    renderPage();
    await userEvent.setup().click(screen.getByRole("button", { name: "Create New Inspection" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/inspections", { method: "POST" });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/inspections/insp-1/edit"));
  });

  it("while creating, Import from Workiz is disabled", async () => {
    fetchMock.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await userEvent.setup().click(screen.getByRole("button", { name: "Create New Inspection" }));
    expect(screen.getByRole("button", { name: /Creating/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import from Workiz (legacy)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import from FieldCall" })).toBeDisabled();
  });

  it("while importing from Workiz, Create New Inspection is disabled", async () => {
    const user = userEvent.setup();
    renderPage();
    fetchMock.mockResolvedValueOnce(reply(200, JOBS));
    await user.click(screen.getByRole("button", { name: "Import from Workiz (legacy)" }));
    fetchMock.mockReturnValueOnce(new Promise(() => {}));
    await user.click(await screen.findByRole("button", { name: /Import Workiz job 4696/ }));
    expect(screen.getByRole("button", { name: "Create New Inspection" })).toBeDisabled();
  });

  it("a failed create renders the toast text (the Toaster is mounted)", async () => {
    fetchMock.mockResolvedValueOnce(reply(500, { error: "Failed to create inspection" }));
    renderPage();
    await userEvent.setup().click(screen.getByRole("button", { name: "Create New Inspection" }));
    expect(await screen.findByText("Failed to create inspection")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create New Inspection" })).toBeEnabled();
  });
});
