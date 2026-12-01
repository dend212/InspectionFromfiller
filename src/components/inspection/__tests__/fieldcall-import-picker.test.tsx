import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIELDCALL_ERROR_TEXT } from "@/lib/fieldcall/error-copy";
import type { FieldcallJobRow, FieldcallJobsResponse } from "@/types/fieldcall-import";

const { mockPush, mockSuccess, mockWarning, mockError } = vi.hoisted(() => ({
  mockPush: vi.fn(),
  mockSuccess: vi.fn(),
  mockWarning: vi.fn(),
  mockError: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
vi.mock("sonner", () => ({
  toast: { success: mockSuccess, warning: mockWarning, error: mockError },
}));

import { MATCH_CHECK_FAILED } from "@/components/inspection/possible-duplicate-warning";
import { FieldcallImportPicker } from "../fieldcall-import-picker";

const fetchMock = vi.fn();
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const JOB = "3f6ce4db-2fbc-4607-8cb6-69030e616d6b";
const DEFAULT = "33333333-3333-4333-8333-333333333333";
const ADMIN = "55555555-5555-4555-8555-555555555555";

function row(over: Partial<FieldcallJobRow> = {}): FieldcallJobRow {
  return {
    jobId: JOB,
    jobNumber: "J260176",
    status: "complete",
    inspectionDate: "2026-12-11",
    street: "4821 E Cactus Rd",
    city: "Scottsdale",
    techShortNames: ["Mike R."],
    onSite: {
      checklist: "adeq_onsite",
      requiredTotal: 11,
      requiredDone: 11,
      photos: 2,
      finishedWithOverride: false,
    },
    existing: null,
    meIsOnJob: true,
    ...over,
  };
}
function jobs(over: Partial<FieldcallJobsResponse> = {}): FieldcallJobsResponse {
  return { jobs: [row()], fetchedAt: "2026-12-01T17:00:00.000Z", role: "field_tech", ...over };
}
const office = (over: Partial<FieldcallJobsResponse> = {}) =>
  jobs({
    role: "office_staff",
    inspectors: [
      { id: ADMIN, fullName: "Alex Admin" },
      { id: DEFAULT, fullName: "Daniel Endres" },
    ],
    defaultInspectorId: DEFAULT,
    jobs: [row({ payment: { status: "clear", balanceCents: null } })],
    ...over,
  });

const OPEN = { name: "Import from FieldCall" };
async function openPanel(
  response = reply(200, jobs()),
  props: Partial<React.ComponentProps<typeof FieldcallImportPicker>> = {},
) {
  const user = userEvent.setup();
  const view = render(<FieldcallImportPicker {...props} />);
  fetchMock.mockResolvedValueOnce(response);
  await user.click(screen.getByRole("button", OPEN));
  return { user, ...view };
}
const startImport = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: /^Start import of FieldCall job J260176/ }));
const confirmImport = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(
    screen.getByRole("button", { name: "Import FieldCall job J260176, 4821 E Cactus Rd" }),
  );

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fetchMock.mockReset();
});

describe("opening", () => {
  it("is closed by default and does not call FieldCall", () => {
    render(<FieldcallImportPicker />);
    expect(screen.getByRole("button", OPEN)).toBeEnabled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/ADEQ jobs waiting/)).toBeNull();
  });
  it("shows loading text, then the title with the count", async () => {
    render(<FieldcallImportPicker />);
    let resolve: (v: unknown) => void = () => {};
    fetchMock.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    await userEvent.setup().click(screen.getByRole("button", OPEN));
    expect(screen.getByText("Loading FieldCall jobs…")).toBeInTheDocument();
    resolve(reply(200, jobs()));
    expect(await screen.findByText("ADEQ jobs waiting for a report (1)")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/fieldcall/jobs");
  });
  it("closes again on a second click", async () => {
    const { user } = await openPanel();
    await screen.findByText(/ADEQ jobs waiting/);
    await user.click(screen.getByRole("button", OPEN));
    expect(screen.queryByText(/ADEQ jobs waiting/)).toBeNull();
  });
  it("the refresh icon fetches again", async () => {
    const { user } = await openPanel();
    await screen.findByText(/ADEQ jobs waiting/);
    fetchMock.mockResolvedValueOnce(reply(200, jobs()));
    await user.click(screen.getByRole("button", { name: "Refresh FieldCall jobs" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe("errors", () => {
  it.each(
    Object.entries(FIELDCALL_ERROR_TEXT).filter(
      ([code]) => !["fieldcall_job_not_found", "not_importable"].includes(code),
    ),
  )("%s shows its plain-English text, Retry and the blank hint", async (code, text) => {
    await openPanel(reply(503, { error: "server words", code }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(
      screen.getByText("You can still start a blank inspection with Create New Inspection."),
    ).toBeInTheDocument();
    expect(screen.queryByText(code)).toBeNull();
  });
  it("401 and 403 have their own wording", async () => {
    await openPanel(reply(401, { error: "Unauthorized" }));
    expect(await screen.findByText("Your session expired. Sign in again.")).toBeInTheDocument();
  });
  it("403", async () => {
    await openPanel(reply(403, { error: "Forbidden" }));
    expect(await screen.findByText("Your role can't import from FieldCall.")).toBeInTheDocument();
  });
  it("429 shows the server's own sentence", async () => {
    await openPanel(
      reply(429, { error: "Too many refreshes. Wait a minute.", code: "rate_limited" }),
    );
    expect(await screen.findByText("Too many refreshes. Wait a minute.")).toBeInTheDocument();
  });
  it("a network failure uses the 'isn't answering' text", async () => {
    render(<FieldcallImportPicker />);
    fetchMock.mockRejectedValueOnce(new Error("boom"));
    await userEvent.setup().click(screen.getByRole("button", OPEN));
    expect(await screen.findByText(FIELDCALL_ERROR_TEXT.fieldcall_unavailable)).toBeInTheDocument();
  });
  it("the blank hint is left out when the page does not offer blank inspections (office staff)", async () => {
    await openPanel(reply(503, { error: "x", code: "fieldcall_unavailable" }), {
      showBlankHint: false,
    });
    await screen.findByText(FIELDCALL_ERROR_TEXT.fieldcall_unavailable);
    expect(screen.queryByText(/start a blank inspection/)).toBeNull();
  });
  it("Retry loads again", async () => {
    const { user } = await openPanel(reply(503, { error: "x", code: "fieldcall_unavailable" }));
    await screen.findByText(FIELDCALL_ERROR_TEXT.fieldcall_unavailable);
    fetchMock.mockResolvedValueOnce(reply(200, jobs()));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/ADEQ jobs waiting for a report \(1\)/)).toBeInTheDocument();
  });
});

describe("the list", () => {
  it("empty list", async () => {
    await openPanel(reply(200, jobs({ jobs: [] })));
    expect(
      await screen.findByText("No finished ADEQ jobs are waiting for a report in FieldCall."),
    ).toBeInTheDocument();
    expect(screen.getByText("ADEQ jobs waiting for a report (0)")).toBeInTheDocument();
  });
  it("prints the first line exactly", async () => {
    await openPanel();
    expect(
      await screen.findByText(
        "J260176 · 4821 E Cactus Rd, Scottsdale · Fri Dec 11 · Mike R. · Complete",
      ),
    ).toBeInTheDocument();
  });
  it("skips empty parts and their separators; unknown status shows as received", async () => {
    await openPanel(
      reply(
        200,
        jobs({
          jobs: [
            row({
              jobNumber: null,
              techShortNames: [],
              inspectionDate: null,
              city: "",
              status: "pending_approval",
            }),
          ],
        }),
      ),
    );
    expect(
      await screen.findByText("No number · 4821 E Cactus Rd · No date · Pending approval"),
    ).toBeInTheDocument();
  });
  it.each([
    ["complete", "Complete"],
    ["invoiced", "Invoiced"],
    ["pending_approval", "Pending approval"],
    ["weird", "weird"],
  ])("status %s prints as %s", async (status, label) => {
    await openPanel(reply(200, jobs({ jobs: [row({ status })] })));
    expect(await screen.findByText(new RegExp(` · ${label}$`))).toBeInTheDocument();
  });
  it("finished checklist: On site 11/11 ✓ · 2 photos", async () => {
    await openPanel();
    expect(await screen.findByText("On site: 11/11 ✓ · 2 photos")).toBeInTheDocument();
  });
  it("one photo is singular", async () => {
    await openPanel(
      reply(
        200,
        jobs({
          jobs: [
            row({
              onSite: {
                checklist: "adeq_onsite",
                requiredTotal: 11,
                requiredDone: 11,
                photos: 1,
                finishedWithOverride: false,
              },
            }),
          ],
        }),
      ),
    );
    expect(await screen.findByText("On site: 11/11 ✓ · 1 photo")).toBeInTheDocument();
  });
  it("override: amber 'finished with override'", async () => {
    await openPanel(
      reply(
        200,
        jobs({
          jobs: [
            row({
              onSite: {
                checklist: "adeq_onsite",
                requiredTotal: 11,
                requiredDone: 9,
                photos: 1,
                finishedWithOverride: true,
              },
            }),
          ],
        }),
      ),
    );
    const el = await screen.findByText("On site: 9/11 · finished with override");
    expect(el.className).toMatch(/amber/);
  });
  it("legacy and none are grey", async () => {
    await openPanel(
      reply(
        200,
        jobs({
          jobs: [
            row({
              onSite: {
                checklist: "legacy",
                requiredTotal: 0,
                requiredDone: 0,
                photos: 0,
                finishedWithOverride: false,
              },
            }),
            row({
              jobId: "9a6ce4db-2fbc-4607-8cb6-69030e616d6b",
              jobNumber: "J2",
              onSite: {
                checklist: "none",
                requiredTotal: 0,
                requiredDone: 0,
                photos: 0,
                finishedWithOverride: false,
              },
            }),
          ],
        }),
      ),
    );
    expect(
      await screen.findByText("Old checklist: address and old answers only"),
    ).toBeInTheDocument();
    expect(screen.getByText("No checklist")).toBeInTheDocument();
  });
  it("payment lines only when payment is present", async () => {
    await openPanel(reply(200, jobs()));
    await screen.findByText(/ADEQ jobs waiting/);
    expect(screen.queryByText(/Waiting on payment|No invoice yet/)).toBeNull();
  });
  it("owed and no-invoice lines for office staff; clear shows nothing", async () => {
    await openPanel(
      reply(
        200,
        office({
          jobs: [
            row({ payment: { status: "owed", balanceCents: 35_000 } }),
            row({
              jobId: "9a6ce4db-2fbc-4607-8cb6-69030e616d6b",
              jobNumber: "J2",
              payment: { status: "no_invoice", balanceCents: null },
            }),
            row({
              jobId: "8a6ce4db-2fbc-4607-8cb6-69030e616d6b",
              jobNumber: "J3",
              payment: { status: "clear", balanceCents: null },
            }),
          ],
        }),
      ),
    );
    expect(await screen.findByText("Waiting on payment ($350.00)")).toBeInTheDocument();
    expect(screen.getByText("No invoice yet")).toBeInTheDocument();
    expect(screen.getAllByText(/Waiting on payment|No invoice yet/)).toHaveLength(2);
  });
  it("truncated, match check failed and key expiry notices", async () => {
    await openPanel(
      reply(
        200,
        jobs({ truncated: true, matchCheckFailed: true, keyExpiresAt: "2026-12-20T07:00:00.000Z" }),
      ),
    );
    expect(
      await screen.findByText("Showing the newest 1 jobs. Older ones are not listed."),
    ).toBeInTheDocument();
    expect(screen.getByText(MATCH_CHECK_FAILED)).toBeInTheDocument();
    const keyNote = screen.getByText(
      /The FieldCall connection key expires on Dec 20, 2026\. An admin should make a new one in FieldCall → Settings → API\./,
    );
    expect(keyNote.className).toMatch(/amber/);
  });
  it("hostile FieldCall text renders as text, never as HTML", async () => {
    await openPanel(
      reply(
        200,
        jobs({
          jobs: [
            row({
              street: "<img src=x onerror=alert(1)>",
              city: "<b>bold</b>",
              jobNumber: "<script>x</script>",
              techShortNames: ["<i>Z</i>"],
            }),
          ],
        }),
      ),
    );
    expect(await screen.findByText(/<img src=x onerror=alert\(1\)>/)).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("b")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("i")).toBeNull();
  });
});

describe("importing as office staff", () => {
  it("Import opens the confirm with the default inspector preselected and the date", async () => {
    const { user } = await openPanel(reply(200, office()));
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    const select = screen.getByRole("combobox", {
      name: "Inspector of record",
    }) as HTMLSelectElement;
    expect(select.value).toBe(DEFAULT);
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Alex Admin", "Daniel Endres"]);
    expect(screen.getByText("Date of inspection: Fri Dec 11")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });
  it("a missing date says so", async () => {
    const { user } = await openPanel(reply(200, office({ jobs: [row({ inspectionDate: null })] })));
    await screen.findByText(/ADEQ jobs waiting/);
    await user.click(screen.getByRole("button", { name: /^Start import of FieldCall job/ }));
    expect(
      screen.getByText("Date of inspection: not set in FieldCall; enter it in the form"),
    ).toBeInTheDocument();
  });
  it("Cancel closes the confirm and nothing is posted", async () => {
    const { user } = await openPanel(reply(200, office()));
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("posts the chosen inspector, then toasts and opens the draft", async () => {
    const { user } = await openPanel(reply(200, office()));
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    await user.selectOptions(screen.getByRole("combobox", { name: "Inspector of record" }), ADMIN);
    fetchMock.mockResolvedValueOnce(
      reply(201, {
        inspectionId: "insp-1",
        existing: false,
        jobNumber: "J260176",
        filled: 14,
        photos: { copied: 2, failed: 0 },
        issues: 0,
        prefill: { status: "started", runId: "r" },
      }),
    );
    await confirmImport(user);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("/api/fieldcall/import");
    expect(JSON.parse(init.body)).toEqual({ jobId: JOB, inspectorId: ADMIN });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/inspections/insp-1/edit"));
    expect(mockSuccess).toHaveBeenCalledWith(
      "Filled 14 fields and 2 photos from FieldCall J260176.",
    );
    expect(mockWarning).not.toHaveBeenCalled();
  });
  it("without a default inspector the first option is a prompt and Import stays disabled until a choice", async () => {
    const { user } = await openPanel(reply(200, office({ defaultInspectorId: undefined })));
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    const select = screen.getByRole("combobox", {
      name: "Inspector of record",
    }) as HTMLSelectElement;
    expect(within(select).getAllByRole("option")[0].textContent).toBe("Choose the inspector");
    const go = screen.getByRole("button", {
      name: "Import FieldCall job J260176, 4821 E Cactus Rd",
    });
    expect(go).toBeDisabled();
    await user.selectOptions(select, ADMIN);
    expect(go).toBeEnabled();
  });
  it("200 existing opens the review page for office staff", async () => {
    const { user } = await openPanel(reply(200, office()));
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    fetchMock.mockResolvedValueOnce(
      reply(200, { inspectionId: "insp-2", existing: true, status: "submitted" }),
    );
    await confirmImport(user);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/review/insp-2"));
  });
});

describe("importing as a field tech", () => {
  it("shows 'Inspector of record: you' and posts only the job id", async () => {
    const { user } = await openPanel();
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    expect(screen.getByText("Inspector of record: you")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    fetchMock.mockResolvedValueOnce(
      reply(201, {
        inspectionId: "insp-1",
        existing: false,
        jobNumber: null,
        filled: 1,
        photos: { copied: 1, failed: 0 },
        issues: 0,
        prefill: { status: "started", runId: "r" },
      }),
    );
    await confirmImport(user);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ jobId: JOB });
    await waitFor(() =>
      expect(mockSuccess).toHaveBeenCalledWith("Filled 1 fields and 1 photo from FieldCall job."),
    );
  });
  it("200 existing for a field tech opens the read-only page unless it is a draft", async () => {
    const { user } = await openPanel();
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    fetchMock.mockResolvedValueOnce(
      reply(200, { inspectionId: "insp-2", existing: true, status: "draft" }),
    );
    await confirmImport(user);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/inspections/insp-2/edit"));
  });
});

describe("toasts and failures", () => {
  async function importWith(response: ReturnType<typeof reply>) {
    const { user } = await openPanel();
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    fetchMock.mockResolvedValueOnce(response);
    await confirmImport(user);
    return user;
  }
  const created = (over: Record<string, unknown> = {}) => ({
    inspectionId: "i",
    existing: false,
    jobNumber: "J260176",
    filled: 3,
    photos: { copied: 1, failed: 1 },
    issues: 1,
    prefill: { status: "started", runId: "r" },
    ...over,
  });

  it("a failed photo adds a warning toast", async () => {
    await importWith(reply(201, created()));
    await waitFor(() =>
      expect(mockWarning).toHaveBeenCalledWith(
        "1 photo couldn't be copied; see the note at the top of the form.",
      ),
    );
    expect(mockPush).toHaveBeenCalledWith("/inspections/i/edit");
  });
  it("two failed photos are plural", async () => {
    await importWith(reply(201, created({ photos: { copied: 0, failed: 2 } })));
    await waitFor(() =>
      expect(mockWarning).toHaveBeenCalledWith(
        "2 photos couldn't be copied; see the note at the top of the form.",
      ),
    );
  });
  it("prefill skipped and failed toasts use FieldCall wording", async () => {
    await importWith(
      reply(
        201,
        created({
          photos: { copied: 2, failed: 0 },
          prefill: { status: "skipped", reason: "address_unparseable" },
        }),
      ),
    );
    await waitFor(() => expect(mockWarning).toHaveBeenCalledTimes(1));
    expect(mockWarning.mock.calls[0][0]).toMatch(/Imported from FieldCall/);
    expect(mockWarning.mock.calls[0][0]).toMatch(/street address couldn't be read/);
  });
  it("prefill failed", async () => {
    await importWith(
      reply(201, created({ photos: { copied: 2, failed: 0 }, prefill: { status: "failed" } })),
    );
    await waitFor(() => expect(mockWarning.mock.calls[0][0]).toMatch(/Find records/));
  });
  it("409 turns the row into 'Imported by another inspector' and nothing navigates", async () => {
    await importWith(
      reply(409, {
        error: "This FieldCall job was already imported by another inspector.",
        code: "already_imported",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Imported by another inspector" }),
    ).toBeDisabled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockError).toHaveBeenCalledWith(
      "This FieldCall job was already imported by another inspector.",
    );
  });
  it("a server error shows its sentence on the row and in a toast, and unlocks the page", async () => {
    await importWith(
      reply(502, {
        error: FIELDCALL_ERROR_TEXT.fieldcall_bad_response,
        code: "fieldcall_bad_response",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      FIELDCALL_ERROR_TEXT.fieldcall_bad_response,
    );
    expect(mockError).toHaveBeenCalledWith(FIELDCALL_ERROR_TEXT.fieldcall_bad_response);
    // the confirm stays open so the person can simply try again
    expect(
      screen.getByRole("button", { name: "Import FieldCall job J260176, 4821 E Cactus Rd" }),
    ).toBeEnabled();
  });
  it("not_on_job (403 with a code) shows its own sentence, not the role message", async () => {
    await importWith(
      reply(403, { error: "You weren't on this job in FieldCall.", code: "not_on_job" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You weren't on this job in FieldCall.",
    );
  });
  it("a bare 401 or a network error uses the standard wording", async () => {
    await importWith(reply(401, { error: "Unauthorized" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session expired. Sign in again.",
    );
  });
  it("a network failure says to try again", async () => {
    const { user } = await openPanel();
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    fetchMock.mockRejectedValueOnce(new Error("x"));
    await confirmImport(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't import this job. Try again.",
    );
  });
});

describe("existing drafts", () => {
  it("Open existing for a draft, Report submitted for the rest, using the role's route", async () => {
    const { user } = await openPanel(
      reply(
        200,
        office({
          jobs: [
            row({ existing: { canOpen: true, inspectionId: "d1", status: "draft" } }),
            row({
              jobId: "9a6ce4db-2fbc-4607-8cb6-69030e616d6b",
              jobNumber: "J2",
              existing: { canOpen: true, inspectionId: "s1", status: "submitted" },
            }),
          ],
        }),
      ),
    );
    await screen.findByText(/ADEQ jobs waiting/);
    await user.click(
      screen.getByRole("button", { name: /Open the inspection for FieldCall job J260176/ }),
    );
    expect(mockPush).toHaveBeenCalledWith("/inspections/d1/edit");
    await user.click(
      screen.getByRole("button", { name: "Open the inspection for FieldCall job J2" }),
    );
    expect(mockPush).toHaveBeenCalledWith("/review/s1");
    expect(screen.getByText("Report submitted")).toBeInTheDocument();
  });
  it("canOpen false is a disabled 'Imported by another inspector'", async () => {
    await openPanel(reply(200, jobs({ jobs: [row({ existing: { canOpen: false } })] })));
    expect(
      await screen.findByRole("button", { name: "Imported by another inspector" }),
    ).toBeDisabled();
  });
});

describe("locking while an import runs", () => {
  it("every other action is disabled, and the page is told", async () => {
    const onBusyChange = vi.fn();
    const { user } = await openPanel(
      reply(
        200,
        jobs({
          jobs: [row(), row({ jobId: "9a6ce4db-2fbc-4607-8cb6-69030e616d6b", jobNumber: "J2" })],
        }),
      ),
      { onBusyChange },
    );
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    fetchMock.mockReturnValueOnce(new Promise(() => {}));
    await confirmImport(user);
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("button", { name: "Import from FieldCall" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Refresh FieldCall jobs" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /^Start import of FieldCall job J2/ }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });
  it("keeps the lock while navigating after a success", async () => {
    const onBusyChange = vi.fn();
    const { user } = await openPanel(reply(200, jobs()), { onBusyChange });
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    fetchMock.mockResolvedValueOnce(
      reply(201, {
        inspectionId: "i",
        existing: false,
        jobNumber: "J260176",
        filled: 1,
        photos: { copied: 0, failed: 0 },
        issues: 0,
        prefill: { status: "started", runId: "r" },
      }),
    );
    await confirmImport(user);
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    expect(onBusyChange).not.toHaveBeenCalledWith(false);
  });
  it("a click that arrives twice sends one request", async () => {
    const { user } = await openPanel();
    await screen.findByText(/ADEQ jobs waiting/);
    await startImport(user);
    fetchMock.mockReturnValueOnce(new Promise(() => {}));
    const go = screen.getByRole("button", {
      name: "Import FieldCall job J260176, 4821 E Cactus Rd",
    });
    await user.dblClick(go);
    expect(fetchMock.mock.calls.filter((c) => c[0] === "/api/fieldcall/import")).toHaveLength(1);
  });
  it("the page's own disabled flag locks it too", async () => {
    render(<FieldcallImportPicker disabled />);
    expect(screen.getByRole("button", OPEN)).toBeDisabled();
  });
});
