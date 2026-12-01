import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type * as React from "react";
import { useForm } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BADGE_HOVER_CLOSE_DELAY_MS, ProvenanceBadge } from "@/components/prefill/provenance-badge";
import { ProvenanceProvider } from "@/components/prefill/provenance-context";
import type { FieldProvenance, ProvenanceEntry } from "@/lib/prefill/types";
import { getDefaultFormValues } from "@/lib/validators/inspection";
import type { InspectionFormData } from "@/types/inspection";

const ENTRY: ProvenanceEntry = {
  source: "permit",
  state: "prefilled",
  kind: "fill",
  value: "1250",
  confidence: 0.92,
  explanation: "Permit OW-17-00474 · Discharge Authorization p.1",
  evidence: "Septic Tank Qty 1 Capacity 1250",
  sourceUrl: "/api/inspections/insp-1/records/rec-1#page=1",
  page: 1,
  at: "2026-09-11T10:00:00.000Z",
};
const FIELD = "septicTank.tanks.0.tankCapacity";

function Harness({
  initial,
  readOnly,
  children,
}: {
  initial: FieldProvenance;
  readOnly?: boolean;
  children: React.ReactNode;
}) {
  const form = useForm<InspectionFormData>({
    defaultValues: getDefaultFormValues("Tech") as unknown as InspectionFormData,
  });
  return (
    <ProvenanceProvider form={form} inspectionId="insp-1" initial={initial} readOnly={readOnly}>
      {children}
    </ProvenanceProvider>
  );
}

function renderBadge(entry: ProvenanceEntry | null, readOnly = false) {
  return render(
    <Harness initial={entry ? { [FIELD]: entry } : {}} readOnly={readOnly}>
      <ProvenanceBadge fieldPath={FIELD} />
    </Harness>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
});

afterEach(() => {
  // Unmount before unstubbing fetch — otherwise RTL's own auto-unmount cleanup
  // fires after the stub is gone and the provider's unmount flush hits real
  // fetch, logging "[provenance] save failed" noise to stderr.
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProvenanceBadge", () => {
  it("renders nothing without an entry, for suggestions, and for warnings", () => {
    const { container: none } = renderBadge(null);
    expect(none.querySelector("button")).toBeNull();
    const { container: suggested } = renderBadge({ ...ENTRY, state: "suggested" });
    expect(suggested.querySelector("button")).toBeNull();
    const { container: warning } = renderBadge({ ...ENTRY, kind: "warning", value: "" });
    expect(warning.querySelector("button")).toBeNull();
  });

  it("is a button with the source and confidence in its accessible name and visible text", () => {
    renderBadge(ENTRY);
    const badge = screen.getByRole("button", { name: "Prefilled from Permit records, 92% confidence" });
    expect(badge).toHaveTextContent("92%");
    expect(badge.querySelector("span")).toHaveClass("bg-amber-500");
  });

  it("shows grey 'edited' and green 'verified' states with distinct labels", () => {
    renderBadge({ ...ENTRY, state: "edited" });
    const edited = screen.getByRole("button", { name: "Edited after prefill from Permit records, 92% confidence" });
    expect(edited).toHaveTextContent("edited");
    expect(edited.querySelector("span")).toHaveClass("bg-gray-400");
  });

  it("opens a popover with explanation, evidence and an external source link", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY);
    await user.click(screen.getByRole("button", { name: /prefilled from permit records/i }));

    expect(await screen.findByText("Permit OW-17-00474 · Discharge Authorization p.1")).toBeInTheDocument();
    expect(screen.getByText("Permit records")).toBeInTheDocument();
    expect(screen.getByText(/Septic Tank Qty 1 Capacity 1250/)).toBeInTheDocument();
    expect(screen.getByText("1250")).toBeInTheDocument();

    const link = screen.getByRole("link", { name: /open source \(p\. 1\)/i });
    expect(link).toHaveAttribute("href", "/api/inspections/insp-1/records/rec-1#page=1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("shows a human label instead of the raw enum token in the popover value line", async () => {
    const user = userEvent.setup();
    render(
      <Harness initial={{ "facilityInfo.wastewaterSource": { ...ENTRY, value: "residential" } }}>
        <ProvenanceBadge fieldPath="facilityInfo.wastewaterSource" />
      </Harness>,
    );
    await user.click(screen.getByRole("button", { name: /prefilled from permit records/i }));
    expect(await screen.findByText("Residential")).toBeInTheDocument();
    expect(screen.queryByText("residential")).toBeNull();
  });

  it("renders an https:// source URL as a link", async () => {
    const user = userEvent.setup();
    renderBadge({ ...ENTRY, sourceUrl: "https://mcassessor.maricopa.gov/mcs/?q=219-11-121" });
    await user.click(screen.getByRole("button", { name: /prefilled from permit records/i }));
    const link = await screen.findByRole("link", { name: /open source/i });
    expect(link).toHaveAttribute("href", "https://mcassessor.maricopa.gov/mcs/?q=219-11-121");
  });

  it("never renders an unsafe sourceUrl as a link, showing the page number as plain text instead", async () => {
    const user = userEvent.setup();
    for (const unsafe of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://example.com",
    ]) {
      const { unmount } = renderBadge({ ...ENTRY, sourceUrl: unsafe });
      await user.click(screen.getByRole("button", { name: /prefilled from permit records/i }));
      expect(await screen.findByText("Permit OW-17-00474 · Discharge Authorization p.1")).toBeInTheDocument();
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.getByText("p. 1")).toBeInTheDocument();
      unmount();
    }
  });

  it("Verify turns the badge into the verified state", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY);
    await user.click(screen.getByRole("button", { name: /prefilled from permit records/i }));
    await user.click(await screen.findByRole("button", { name: "Verify" }));

    const verified = screen.getByRole("button", {
      name: "Verified. Prefilled from Permit records, 92% confidence",
    });
    expect(verified).toHaveTextContent("verified");
    expect(verified.querySelector("span")).toHaveClass("bg-emerald-600");
  });

  it("Clear removes the badge", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY);
    await user.click(screen.getByRole("button", { name: /prefilled from permit records/i }));
    await user.click(await screen.findByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("button", { name: /prefilled from/i })).toBeNull();
  });

  it("opens on hover and closes shortly after the pointer leaves", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY);
    const badge = screen.getByRole("button", { name: /prefilled from permit records/i });
    await user.hover(badge);
    expect(await screen.findByText("Permit records")).toBeInTheDocument();
    // A hover peek never steals focus from where the user is
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Verify" }));
    await user.unhover(badge);
    // Still open during the grace period so the pointer can travel into the card
    expect(screen.getByText("Permit records")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Permit records")).toBeNull(), {
      timeout: BADGE_HOVER_CLOSE_DELAY_MS * 5,
    });
  });

  it("a hover peek that closes on its timer leaves focus in the field the user is typing in", async () => {
    const user = userEvent.setup();
    render(
      <Harness initial={{ [FIELD]: ENTRY }}>
        <input aria-label="Tank capacity" />
        <ProvenanceBadge fieldPath={FIELD} />
      </Harness>,
    );
    const input = screen.getByRole("textbox", { name: "Tank capacity" });
    const badge = screen.getByRole("button", { name: /prefilled from permit records/i });
    await user.click(input);
    expect(input).toHaveFocus();
    await user.hover(badge);
    expect(await screen.findByText("Permit records")).toBeInTheDocument();
    expect(input).toHaveFocus();
    await user.unhover(badge);
    await waitFor(() => expect(screen.queryByText("Permit records")).toBeNull(), {
      timeout: BADGE_HOVER_CLOSE_DELAY_MS * 5,
    });
    // Radix returns focus to the trigger on close unless told not to: the user never left the
    // input, so the badge must not grab focus out from under them
    await new Promise((r) => setTimeout(r, 20));
    expect(input).toHaveFocus();
    expect(badge).not.toHaveFocus();
  });

  it("Escape while peeked closes the popover and leaves focus in the field", async () => {
    const user = userEvent.setup();
    render(
      <Harness initial={{ [FIELD]: ENTRY }}>
        <input aria-label="Tank capacity" />
        <ProvenanceBadge fieldPath={FIELD} />
      </Harness>,
    );
    const input = screen.getByRole("textbox", { name: "Tank capacity" });
    const badge = screen.getByRole("button", { name: /prefilled from permit records/i });
    await user.click(input);
    await user.hover(badge);
    expect(await screen.findByText("Permit records")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Permit records")).toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    expect(input).toHaveFocus();
    expect(badge).not.toHaveFocus();
  });

  it("stays open while the pointer is inside the popover so Verify / Clear can be reached from a hover", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY);
    const badge = screen.getByRole("button", { name: /prefilled from permit records/i });
    await user.hover(badge);
    const verify = await screen.findByRole("button", { name: "Verify" });
    await user.unhover(badge);
    await user.hover(verify);
    // Longer than the close delay: the card must not have gone away
    await new Promise((r) => setTimeout(r, BADGE_HOVER_CLOSE_DELAY_MS * 2));
    expect(screen.getByRole("button", { name: "Verify" })).toBeInTheDocument();
    await user.click(verify);
    expect(
      screen.getByRole("button", { name: "Verified. Prefilled from Permit records, 92% confidence" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Permit records")).toBeNull();
  });

  it("a click after a hover pins the popover open; a second click closes it", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY);
    const badge = screen.getByRole("button", { name: /prefilled from permit records/i });
    await user.hover(badge);
    expect(await screen.findByText("Permit records")).toBeInTheDocument();
    await user.click(badge);
    expect(screen.getByText("Permit records")).toBeInTheDocument();
    await user.unhover(badge);
    await new Promise((r) => setTimeout(r, BADGE_HOVER_CLOSE_DELAY_MS * 2));
    expect(screen.getByText("Permit records")).toBeInTheDocument();
    await user.click(badge);
    expect(screen.queryByText("Permit records")).toBeNull();
  });

  it("opens on keyboard focus and closes when focus moves on", async () => {
    const user = userEvent.setup();
    render(
      <Harness initial={{ [FIELD]: ENTRY }}>
        <ProvenanceBadge fieldPath={FIELD} />
        <button type="button">next</button>
      </Harness>,
    );
    await user.tab();
    const badge = screen.getByRole("button", { name: /prefilled from permit records/i });
    expect(badge).toHaveFocus();
    expect(await screen.findByText("Permit records")).toBeInTheDocument();
    // Focus stays on the badge: a peek must not hijack keyboard navigation
    expect(badge).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "next" })).toHaveFocus();
    await waitFor(() => expect(screen.queryByText("Permit records")).toBeNull(), {
      timeout: BADGE_HOVER_CLOSE_DELAY_MS * 5,
    });
  });

  it("Enter on a focused badge moves focus into the popover so Verify / Clear are keyboard-reachable", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY);
    await user.tab();
    const badge = screen.getByRole("button", { name: /prefilled from permit records/i });
    expect(badge).toHaveFocus();
    await user.keyboard("{Enter}");
    const verify = await screen.findByRole("button", { name: "Verify" });
    const card = verify.closest("[data-slot=popover-content]") as HTMLElement;
    // Focus moved into the card (its first tabbable, like Radix's own auto-focus)
    await waitFor(() => expect(card).toContainElement(document.activeElement as HTMLElement));
    expect(badge).not.toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Permit records")).toBeNull());
    expect(badge).toHaveFocus();
  });

  it("hides Verify and Clear when read-only but still shows the details", async () => {
    const user = userEvent.setup();
    renderBadge(ENTRY, true);
    await user.click(screen.getByRole("button", { name: /prefilled from permit records/i }));
    expect(await screen.findByText("Permit OW-17-00474 · Discharge Authorization p.1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });
});

describe("ProvenanceBadge: FieldCall on-site answers", () => {
  const ONSITE: ProvenanceEntry = {
    source: "fieldcall",
    state: "prefilled",
    kind: "fill",
    value: "1000",
    confidence: 1,
    explanation:
      "From the FieldCall on-site checklist, last answered by Mike Ruiz on Dec 11, 10:42 AM (J260176)",
    recordId: "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
    sourceUrl: "https://fcp.example.test/jobs/3f6ce4db-2fbc-4607-8cb6-69030e616d6b",
    at: "2026-12-11T17:42:00.000Z",
  };

  it('shows "On site" for an on-site entry, with no percentage', () => {
    renderBadge(ONSITE);
    const badge = screen.getByRole("button", { name: /^On site\./ });
    expect(badge).toHaveTextContent("On site");
    expect(badge).not.toHaveTextContent("%");
    expect(badge.querySelector("span")).toHaveClass("bg-teal-600");
  });

  it("aria-label starts with the on-site sentence", () => {
    renderBadge(ONSITE);
    expect(
      screen.getByRole("button", { name: /^On site\. From the FieldCall on-site checklist/ }),
    ).toBeInTheDocument();
  });

  it("popover title is the on-site checklist, no confidence suffix, link to the job on https only", async () => {
    const user = userEvent.setup();
    renderBadge(ONSITE);
    await user.click(screen.getByRole("button", { name: /^On site/ }));
    expect(await screen.findByText("FieldCall on-site checklist")).toBeInTheDocument();
    expect(screen.queryByText(/confidence/)).toBeNull();
    const link = screen.getByRole("link", { name: /open job in fieldcall/i });
    expect(link).toHaveAttribute("href", ONSITE.sourceUrl);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("no link when the source URL is http or unsafe", async () => {
    const user = userEvent.setup();
    renderBadge({ ...ONSITE, sourceUrl: "http://fcp.example.test/jobs/x" });
    await user.click(screen.getByRole("button", { name: /^On site/ }));
    await screen.findByText("FieldCall on-site checklist");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("a parked on-site prior keeps the On site badge, without Verify or Clear", async () => {
    const user = userEvent.setup();
    const parked: ProvenanceEntry = {
      source: "permit",
      state: "suggested",
      kind: "fill",
      value: "1500",
      confidence: 1,
      explanation: "Permit OW-17-00474",
      at: "2026-12-12T00:00:00.000Z",
      prior: ONSITE,
    };
    renderBadge(parked);
    const badge = screen.getByRole("button", { name: /^On site/ });
    expect(badge).toHaveTextContent("On site");
    await user.click(badge);
    await screen.findByText("FieldCall on-site checklist");
    expect(screen.getByText("1000")).toBeInTheDocument(); // the on-site value, not the permit's
    expect(screen.queryByRole("button", { name: "Verify" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("a parked edited prior still shows no badge (unchanged behaviour)", () => {
    const parked: ProvenanceEntry = {
      ...ENTRY,
      state: "suggested",
      prior: { ...ENTRY, state: "edited" },
    };
    const { container } = renderBadge(parked);
    expect(container.querySelector("button")).toBeNull();
  });

  it("a parked FieldCall header fact (no recordId) shows no badge", () => {
    const parked: ProvenanceEntry = {
      ...ENTRY,
      state: "suggested",
      prior: { ...ONSITE, recordId: undefined, state: "edited" },
    };
    const { container } = renderBadge(parked);
    expect(container.querySelector("button")).toBeNull();
  });

  it("a FieldCall header fact (no recordId) shows 90% like any other source", () => {
    renderBadge({
      ...ONSITE,
      recordId: undefined,
      confidence: 0.9,
      explanation: "FieldCall job J260176 · service address",
    });
    expect(
      screen.getByRole("button", { name: /Prefilled from FieldCall, 90% confidence/ }),
    ).toHaveTextContent("90%");
  });

  it("an edited on-site entry shows the normal edited badge", () => {
    renderBadge({ ...ONSITE, state: "edited" });
    expect(
      screen.getByRole("button", { name: /Edited after prefill from FieldCall/ }),
    ).toHaveTextContent("edited");
  });
});
