import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  getSession: vi.fn(),
  rows: vi.fn(),
  jobUrl: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi
    .fn()
    .mockResolvedValue({ auth: { getUser: m.getUser, getSession: m.getSession } }),
}));
vi.mock("@/lib/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: () => m.rows() }) }) }) },
}));
vi.mock("@/lib/fieldcall/job-url", () => ({ fieldcallJobUrl: m.jobUrl }));
vi.mock("@/lib/prefill/run-dto", () => ({ loadLatestRunDTOForDraft: async () => null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    m.redirect(to);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/components/inspection/inspection-wizard", () => ({ InspectionWizard: () => null }));

import EditInspectionPage from "../page";

const ID = "0b9f1c52-7a8e-4a55-9a43-1d2f3e4a5b6c";
const JOB = "3f6ce4db-2fbc-4607-8cb6-69030e616d6b";
const at = "2026-12-01T10:00:00.000Z";
const entry = (source: string, extra: Record<string, unknown> = {}) => ({
  source,
  state: "prefilled",
  kind: "fill",
  value: "x",
  confidence: 1,
  explanation: "e",
  at,
  ...extra,
});
const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  inspectorId: "u1",
  status: "draft",
  formData: null,
  reviewNotes: null,
  fieldProvenance: {},
  fcpJobId: null,
  fcpJobNumber: null,
  fcpImportIssues: [],
  ...over,
});

/** The wizard's props, as the page passes them */
async function wizardProps() {
  const el = await EditInspectionPage({ params: Promise.resolve({ id: ID }) });
  // <div><InspectionWizard inspection={…} /></div>
  return (el.props.children as { props: { inspection: Record<string, unknown> } }).props.inspection;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  m.jobUrl.mockReturnValue("https://fcp.example.test/jobs/x");
});

describe("edit page: FieldCall import props", () => {
  it("passes nothing for a draft that was not imported", async () => {
    m.rows.mockResolvedValue([row()]);
    expect((await wizardProps()).fieldcallImport).toBeNull();
  });
  it("passes the job number, link and issues for an imported draft", async () => {
    const issues = [{ kind: "no_checklist", at }];
    m.rows.mockResolvedValue([
      row({ fcpJobId: JOB, fcpJobNumber: "J260176", fcpImportIssues: issues }),
    ]);
    expect((await wizardProps()).fieldcallImport).toEqual({
      jobNumber: "J260176",
      jobUrl: "https://fcp.example.test/jobs/x",
      issues,
      commentsCopied: false,
    });
    expect(m.jobUrl).toHaveBeenCalledWith(JOB);
  });
  it.each([
    ["septicTank.septicTankComments"],
    ["disposalWorks.disposalWorksComments"],
  ])("commentsCopied when the FieldCall entry is at %s", async (path) => {
    m.rows.mockResolvedValue([
      row({ fcpJobId: JOB, fieldProvenance: { [path]: entry("fieldcall") } }),
    ]);
    expect(
      ((await wizardProps()).fieldcallImport as { commentsCopied: boolean }).commentsCopied,
    ).toBe(true);
  });
  it("commentsCopied when a later fill parked the FieldCall value behind a chip", async () => {
    m.rows.mockResolvedValue([
      row({
        fcpJobId: JOB,
        fieldProvenance: {
          "septicTank.septicTankComments": entry("permit", {
            state: "suggested",
            prior: entry("fieldcall"),
          }),
        },
      }),
    ]);
    expect(
      ((await wizardProps()).fieldcallImport as { commentsCopied: boolean }).commentsCopied,
    ).toBe(true);
  });
  it("not copied when the comments came from somewhere else", async () => {
    m.rows.mockResolvedValue([
      row({
        fcpJobId: JOB,
        fieldProvenance: { "septicTank.septicTankComments": entry("assessor") },
      }),
    ]);
    expect(
      ((await wizardProps()).fieldcallImport as { commentsCopied: boolean }).commentsCopied,
    ).toBe(false);
  });
  it("a link that is not configured stays null", async () => {
    m.jobUrl.mockReturnValue(null);
    m.rows.mockResolvedValue([row({ fcpJobId: JOB })]);
    expect(((await wizardProps()).fieldcallImport as { jobUrl: string | null }).jobUrl).toBeNull();
  });
});
