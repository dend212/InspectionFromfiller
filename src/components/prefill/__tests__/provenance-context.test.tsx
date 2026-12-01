import { act, renderHook } from "@testing-library/react";
import type * as React from "react";
import { type UseFormReturn, useForm } from "react-hook-form";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOOP_PROVENANCE,
  PROVENANCE_SAVE_DEBOUNCE_MS,
  ProvenanceProvider,
  useProvenance,
} from "@/components/prefill/provenance-context";
import { mapFormDataToFields } from "@/lib/pdf/field-mapping";
import type { FieldProvenance, ProvenanceEntry } from "@/lib/prefill/types";
import { createEmptyTank, getDefaultFormValues } from "@/lib/validators/inspection";
import type { InspectionFormData } from "@/types/inspection";

const NOW = "2026-09-11T10:00:00.000Z";

function entry(over: Partial<ProvenanceEntry> = {}): ProvenanceEntry {
  return {
    source: "assessor",
    state: "prefilled",
    kind: "fill",
    value: "JOHN DOE",
    confidence: 1,
    explanation: "Maricopa County Assessor · parcel 219-11-121",
    at: NOW,
    ...over,
  };
}

type FormRef = { current: UseFormReturn<InspectionFormData> | null };
type Tank = InspectionFormData["septicTank"]["tanks"][number];

function makeWrapper(opts: {
  formRef: FormRef;
  initial?: FieldProvenance;
  readOnly?: boolean;
  facility?: Partial<InspectionFormData["facilityInfo"]>;
  tanks?: Tank[];
  patch?: (f: InspectionFormData) => void;
}) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    const defaults = getDefaultFormValues("Tech") as unknown as InspectionFormData;
    opts.patch?.(defaults);
    const form = useForm<InspectionFormData>({
      defaultValues: {
        ...defaults,
        facilityInfo: { ...defaults.facilityInfo, ...opts.facility },
        septicTank: { ...defaults.septicTank, tanks: opts.tanks ?? [] },
      },
    });
    opts.formRef.current = form;
    return (
      <ProvenanceProvider
        form={form}
        inspectionId="insp-1"
        initial={opts.initial ?? {}}
        readOnly={opts.readOnly}
      >
        {children}
      </ProvenanceProvider>
    );
  };
}

function lastPatchBody(): { fieldProvenance: FieldProvenance } {
  const calls = vi.mocked(fetch).mock.calls;
  const [, init] = calls[calls.length - 1];
  return JSON.parse(String(init?.body));
}

// Mocked for the whole file (not per-test) so it stays silenced through
// testing-library's automatic unmount, which runs after our own afterEach
// (afterEach hooks run in reverse registration order) and can otherwise
// trigger a real, un-stubbed persist() call for any test that leaves the
// provenance map dirty without advancing timers to flush it.
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterAll(() => {
  errorSpy.mockRestore();
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
  errorSpy.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useProvenance without a provider", () => {
  it("returns the no-op context so badges render nothing and mutations are ignored", () => {
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"));
    expect(result.current.entry).toBeUndefined();
    expect(result.current.readOnly).toBe(true);
    expect(() => result.current.setMany({ "facilityInfo.facilityName": entry() })).not.toThrow();
    expect(result.current.get("facilityInfo.facilityName")).toBeUndefined();
    expect(NOOP_PROVENANCE.provenance).toEqual({});
  });
});

describe("ProvenanceProvider", () => {
  it("exposes the initial map; bracket paths are normalised on read", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("septicTank.tanks[0].tankCapacity"), {
      wrapper: makeWrapper({
        formRef,
        initial: { "septicTank.tanks.0.tankCapacity": entry({ value: "1250", source: "scan" }) },
      }),
    });
    expect(result.current.entry?.value).toBe("1250");
    expect(result.current.readOnly).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("verify flips the state and persists the whole map after the 1 s debounce", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({
        formRef,
        initial: { "facilityInfo.facilityName": entry() },
        facility: { facilityName: "JOHN DOE" },
      }),
    });

    act(() => result.current.verify("facilityInfo.facilityName"));
    expect(result.current.entry?.state).toBe("verified");
    expect(fetch).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS - 1);
    });
    expect(fetch).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/inspections/insp-1/provenance");
    expect(init?.method).toBe("PATCH");
    expect(lastPatchBody().fieldProvenance["facilityInfo.facilityName"].state).toBe("verified");
  });

  it("coalesces rapid changes into one PATCH", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(), {
      wrapper: makeWrapper({
        formRef,
        initial: {
          "facilityInfo.facilityName": entry(),
          "facilityInfo.facilityCity": entry({ value: "CAREFREE" }),
        },
      }),
    });

    act(() => result.current.verify("facilityInfo.facilityName"));
    act(() => result.current.clear("facilityInfo.facilityCity"));
    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    const map = lastPatchBody().fieldProvenance;
    expect(map["facilityInfo.facilityName"].state).toBe("verified");
    expect(map["facilityInfo.facilityCity"]).toBeUndefined();
  });

  it("clear and dismissSuggestion remove the entry", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(), {
      wrapper: makeWrapper({
        formRef,
        initial: {
          "facilityInfo.facilityName": entry(),
          "designFlow.numberOfBedrooms": entry({ state: "suggested", value: "3" }),
        },
      }),
    });
    act(() => result.current.clear("facilityInfo.facilityName"));
    act(() => result.current.dismissSuggestion("designFlow.numberOfBedrooms"));
    expect(result.current.provenance).toEqual({});
  });

  it("dismissWarning drops only the warning line and leaves the entry (and its state) in place", () => {
    const formRef: FormRef = { current: null };
    const warned = entry({
      value: "residential",
      warning: 'Listing says "Sewer" — confirm this property is on septic',
    });
    const { result } = renderHook(() => useProvenance(), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.wastewaterSource": warned } }),
    });
    act(() => result.current.dismissWarning("facilityInfo.wastewaterSource"));
    const { warning: _warning, ...rest } = warned;
    expect(result.current.provenance["facilityInfo.wastewaterSource"]).toEqual(rest);
    expect(result.current.provenance["facilityInfo.wastewaterSource"]).not.toHaveProperty(
      "warning",
    );
    // persisted like every other mutation
    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(lastPatchBody().fieldProvenance["facilityInfo.wastewaterSource"]).toEqual(rest);
  });

  it("dismissWarning is a no-op for a missing entry or one without a warning", () => {
    const formRef: FormRef = { current: null };
    const plain = entry();
    const { result } = renderHook(() => useProvenance(), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": plain } }),
    });
    const before = result.current.provenance;
    act(() => result.current.dismissWarning("facilityInfo.facilityName"));
    act(() => result.current.dismissWarning("facilityInfo.facilityCity"));
    expect(result.current.provenance).toBe(before);
    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("dismissSuggestion restores the remembered edited entry instead of clearing it", () => {
    const formRef: FormRef = { current: null };
    const edited = entry({ state: "edited", value: "JOHN DOE", at: "2026-09-10T00:00:00.000Z" });
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({
        formRef,
        facility: { facilityName: "JANE DOE" },
        initial: {
          "facilityInfo.facilityName": {
            ...entry({ state: "suggested", value: "J SMITH", source: "permit", runId: "run-2" }),
            prior: edited,
          },
        },
      }),
    });
    act(() => result.current.dismissSuggestion("facilityInfo.facilityName"));
    expect(result.current.entry).toEqual(edited);
    expect(formRef.current?.getValues("facilityInfo.facilityName")).toBe("JANE DOE");

    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(lastPatchBody().fieldProvenance["facilityInfo.facilityName"]).toEqual(edited);
  });

  it("acceptSuggestion drops the remembered prior entry along with the chip", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({
        formRef,
        facility: { facilityName: "JANE DOE" },
        initial: {
          "facilityInfo.facilityName": {
            ...entry({ state: "suggested", value: "J SMITH", source: "permit" }),
            prior: entry({ state: "edited" }),
          },
        },
      }),
    });
    act(() => result.current.acceptSuggestion("facilityInfo.facilityName"));
    expect(formRef.current?.getValues("facilityInfo.facilityName")).toBe("J SMITH");
    expect(result.current.entry).toMatchObject({ state: "prefilled", value: "J SMITH" });
    expect(result.current.entry).not.toHaveProperty("prior");
  });

  it("acceptSuggestion writes the value into the form and marks the entry prefilled", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("designFlow.numberOfBedrooms"), {
      wrapper: makeWrapper({
        formRef,
        initial: {
          "designFlow.numberOfBedrooms": entry({
            state: "suggested",
            value: "3",
            source: "permit",
          }),
        },
      }),
    });
    act(() => result.current.acceptSuggestion("designFlow.numberOfBedrooms"));
    expect(formRef.current?.getValues("designFlow.numberOfBedrooms")).toBe("3");
    expect(result.current.entry?.state).toBe("prefilled");
  });

  it("acceptSuggestion grows the tanks array to reach a suggested tank field", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("septicTank.tanks.1.tankCapacity"), {
      wrapper: makeWrapper({
        formRef,
        tanks: [],
        initial: {
          "septicTank.tanks.1.tankCapacity": entry({
            state: "suggested",
            value: "1000",
            source: "permit",
          }),
        },
      }),
    });
    act(() => result.current.acceptSuggestion("septicTank.tanks.1.tankCapacity"));
    const tanks = formRef.current?.getValues("septicTank.tanks");
    expect(tanks).toHaveLength(2);
    expect(tanks?.[0]).toEqual(createEmptyTank());
    expect(tanks?.[1]).toEqual({ ...createEmptyTank(), tankCapacity: "1000" });
    expect(formRef.current?.getValues("septicTank.numberOfTanks")).toBe("2");
    expect(result.current.entry?.state).toBe("prefilled");
  });

  it("acceptSuggestion on a warning removes it without touching the form", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.wastewaterSource"), {
      wrapper: makeWrapper({
        formRef,
        initial: {
          "facilityInfo.wastewaterSource": entry({
            state: "suggested",
            kind: "warning",
            value: "",
            source: "listing",
          }),
        },
      }),
    });
    act(() => result.current.acceptSuggestion("facilityInfo.wastewaterSource"));
    expect(result.current.entry).toBeUndefined();
    expect(formRef.current?.getValues("facilityInfo.wastewaterSource")).toBe("");
  });

  it("ignores acceptSuggestion for non-suggested or missing entries", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({
        formRef,
        initial: { "facilityInfo.facilityName": entry() },
        facility: { facilityName: "JOHN DOE" },
      }),
    });
    act(() => result.current.acceptSuggestion("facilityInfo.facilityName"));
    act(() => result.current.acceptSuggestion("facilityInfo.nothingHere"));
    expect(result.current.entry?.state).toBe("prefilled");
    expect(formRef.current?.getValues("facilityInfo.facilityName")).toBe("JOHN DOE");
  });

  it("flips prefilled → edited when the form value diverges, not when it merely re-trims", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({
        formRef,
        initial: { "facilityInfo.facilityName": entry() },
        facility: { facilityName: "JOHN DOE" },
      }),
    });

    act(() => formRef.current?.setValue("facilityInfo.facilityName", "JOHN DOE "));
    expect(result.current.entry?.state).toBe("prefilled");

    act(() => formRef.current?.setValue("facilityInfo.facilityName", "JANE DOE"));
    expect(result.current.entry?.state).toBe("edited");
    expect(result.current.entry?.value).toBe("JOHN DOE");
  });

  it("flips nested entries when a parent array is replaced (scan flow writes whole tank arrays)", () => {
    const formRef: FormRef = { current: null };
    const tank = { tankCapacity: "1250" } as unknown as Tank;
    const { result } = renderHook(() => useProvenance("septicTank.tanks.0.tankCapacity"), {
      wrapper: makeWrapper({
        formRef,
        initial: { "septicTank.tanks.0.tankCapacity": entry({ value: "1250", source: "scan" }) },
        tanks: [tank],
      }),
    });
    act(() => formRef.current?.setValue("septicTank.tanks", [{ ...tank, tankCapacity: "1000" }]));
    expect(result.current.entry?.state).toBe("edited");
  });

  it("setMany merges entries and normalises bracket keys", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": entry() } }),
    });
    act(() =>
      result.current.setMany({
        "septicTank.tanks[1].tankCapacity": entry({ value: "1000", source: "scan" }),
      }),
    );
    expect(Object.keys(result.current.provenance).sort()).toEqual([
      "facilityInfo.facilityName",
      "septicTank.tanks.1.tankCapacity",
    ]);
  });

  it("does not persist when readOnly", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({
        formRef,
        readOnly: true,
        initial: { "facilityInfo.facilityName": entry() },
      }),
    });
    expect(result.current.readOnly).toBe(true);
    act(() => result.current.verify("facilityInfo.facilityName"));
    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS * 2);
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("flushes a pending save on unmount", () => {
    const formRef: FormRef = { current: null };
    const { result, unmount } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": entry() } }),
    });
    act(() => result.current.verify("facilityInfo.facilityName"));
    expect(fetch).not.toHaveBeenCalled();
    unmount();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("re-arms dirty and logs when a PATCH fails, so the next change retries with the latest map", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({
        formRef,
        initial: { "facilityInfo.facilityName": entry() },
        facility: { facilityName: "JOHN DOE" },
      }),
    });

    act(() => result.current.verify("facilityInfo.facilityName"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith("[provenance] save failed", expect.any(Error));

    // A later interaction (not just the failed PATCH's own retry) must still see dirty=true
    // and resend the latest map — the failure must not be lost silently.
    act(() => result.current.verify("facilityInfo.facilityName"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(lastPatchBody().fieldProvenance["facilityInfo.facilityName"].state).toBe("verified");
  });

  it("flushes a retry PATCH on unmount after a failed save", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("network down"));
    const formRef: FormRef = { current: null };
    const { result, unmount } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": entry() } }),
    });

    act(() => result.current.verify("facilityInfo.facilityName"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith("[provenance] save failed", expect.any(Error));

    // Unmount happens before the scheduled retry fires — the flush-on-unmount path
    // must still see dirty=true and attempt the PATCH itself.
    unmount();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("treats a non-2xx PATCH as a failure: logs status + body, re-arms dirty and retries once", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: () => Promise.resolve('{"error":"Invalid provenance"}'),
    } as Response);
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": entry() } }),
    });

    act(() => result.current.verify("facilityInfo.facilityName"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      "[provenance] save failed",
      400,
      '{"error":"Invalid provenance"}',
    );

    // The bounded retry fires on its own with the latest map
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(lastPatchBody().fieldProvenance["facilityInfo.facilityName"].state).toBe("verified");
  });

  it("does not retry more than once for consecutive failures", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("network down"));
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": entry() } }),
    });

    act(() => result.current.verify("facilityInfo.facilityName"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS * 5);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("resets the retry guard after a success, so a later failure gets a fresh bounded retry", async () => {
    vi.mocked(fetch)
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ ok: true } as Response)
      .mockRejectedValueOnce(new Error("network down again"))
      .mockResolvedValueOnce({ ok: true } as Response);
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": entry() } }),
    });

    // 1st save fails, its retry succeeds
    act(() => result.current.verify("facilityInfo.facilityName"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS * 2);
    });
    expect(fetch).toHaveBeenCalledTimes(2);

    // A later save fails again — it must get its own retry (guard was reset on success)
    act(() => result.current.verify("facilityInfo.facilityName"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS * 2);
    });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("never schedules a retry timer after unmount when the unmount flush fails", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("network down"));
    const formRef: FormRef = { current: null };
    const { result, unmount } = renderHook(() => useProvenance("facilityInfo.facilityName"), {
      wrapper: makeWrapper({ formRef, initial: { "facilityInfo.facilityName": entry() } }),
    });

    act(() => result.current.verify("facilityInfo.facilityName"));
    unmount(); // flushes the dirty map → fetch #1 rejects after unmount
    expect(fetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROVENANCE_SAVE_DEBOUNCE_MS * 5);
    });
    expect(errorSpy).toHaveBeenCalledWith("[provenance] save failed", expect.any(Error));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("secondary (Workiz) slot — spec §6.3 / §6.4", () => {
  const AT = "2026-10-12T17:04:05.000Z";
  const workiz = (
    value: ProvenanceEntry["value"],
    over: Partial<ProvenanceEntry> = {},
  ): ProvenanceEntry => ({
    source: "workiz",
    state: "suggested",
    kind: "fill",
    value,
    confidence: 0.6,
    explanation: "Workiz client (job #4696)",
    at: AT,
    ...over,
  });

  it("getSecondary reads the secondary key; get() still reads the primary", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.sellerName"), {
      wrapper: makeWrapper({
        formRef,
        initial: {
          "facilityInfo.sellerName": entry({ value: "OWNER OF RECORD" }),
          "secondary.facilityInfo.sellerName": workiz("Test Client"),
        },
      }),
    });
    expect(result.current.getSecondary("facilityInfo.sellerName")?.value).toBe("Test Client");
    expect(result.current.entry?.value).toBe("OWNER OF RECORD");
  });

  it("acceptSecondary writes the value, makes the primary an edited Workiz entry (keeping a warning, dropping prior), keeps the secondary and persists", async () => {
    const formRef: FormRef = { current: null };
    const prior = entry({ state: "edited", value: "Typed" });
    const { result } = renderHook(() => useProvenance("facilityInfo.sellerName"), {
      wrapper: makeWrapper({
        formRef,
        facility: { sellerName: "OWNER OF RECORD" },
        initial: {
          "facilityInfo.sellerName": entry({
            value: "OWNER OF RECORD",
            warning: "Check owner",
            prior,
          }),
          "secondary.facilityInfo.sellerName": workiz("Test Client"),
        },
      }),
    });
    act(() => result.current.acceptSecondary("facilityInfo.sellerName"));
    expect(formRef.current?.getValues("facilityInfo.sellerName")).toBe("Test Client");
    const primary = result.current.get("facilityInfo.sellerName");
    expect(primary).toMatchObject({
      source: "workiz",
      state: "edited",
      value: "Test Client",
      warning: "Check owner",
    });
    expect(primary?.prior).toBeUndefined();
    expect(result.current.getSecondary("facilityInfo.sellerName")).toEqual(workiz("Test Client"));
    await act(async () => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    const body = lastPatchBody();
    expect(body.fieldProvenance["facilityInfo.sellerName"].state).toBe("edited");
    expect(body.fieldProvenance["secondary.facilityInfo.sellerName"]).toBeDefined();
  });

  it("grows the tanks array for a tanks.0 path", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("septicTank.tanks.0.tankCapacity"), {
      wrapper: makeWrapper({
        formRef,
        tanks: [],
        initial: {
          "secondary.septicTank.tanks.0.tankCapacity": workiz("1500", { confidence: 0.85 }),
        },
      }),
    });
    act(() => result.current.acceptSecondary("septicTank.tanks.0.tankCapacity"));
    expect(formRef.current?.getValues("septicTank.tanks.0.tankCapacity")).toBe("1500");
  });

  it.each([
    "septicTank.septicTankComments",
    "disposalWorks.disposalWorksComments",
  ] as const)("%s: appends to existing text and replaces only when empty", (path) => {
    const [section, field] = path.split(".") as ["septicTank" | "disposalWorks", string];
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(path), {
      wrapper: makeWrapper({
        formRef,
        patch: (f) => {
          (f[section] as Record<string, unknown>)[field] = "Baffle cracked.  ";
        },
        initial: { [`secondary.${path}`]: workiz("Roots at outlet.", { confidence: 0.8 }) },
      }),
    });
    act(() => result.current.acceptSecondary(path));
    expect(formRef.current?.getValues(path)).toBe("Baffle cracked.\n\nRoots at outlet.");
    expect(result.current.get(path)?.value).toBe("Baffle cracked.\n\nRoots at outlet.");

    act(() => formRef.current?.setValue(path, ""));
    act(() => result.current.acceptSecondary(path));
    expect(formRef.current?.getValues(path)).toBe("Roots at outlet.");
  });

  it("accepting a comments secondary marks it accepted, so editing the text never re-offers it, and a second accept appends nothing", () => {
    const formRef: FormRef = { current: null };
    const path = "septicTank.septicTankComments";
    const { result } = renderHook(() => useProvenance(path), {
      wrapper: makeWrapper({
        formRef,
        patch: (f) => {
          f.septicTank.septicTankComments = "Baffle cracked.";
        },
        initial: { [`secondary.${path}`]: workiz("Roots at outlet.") },
      }),
    });
    act(() => result.current.acceptSecondary(path));
    expect(result.current.getSecondary(path)?.state).toBe("edited");
    // Edited text no longer contains the Workiz text; forcing another accept must not append it twice
    act(() => formRef.current?.setValue(path, "Baffle cracked.\n\nRoots at outlet."));
    act(() => result.current.acceptSecondary(path));
    expect(formRef.current?.getValues(path)).toBe("Baffle cracked.\n\nRoots at outlet.");
  });

  it("an append longer than the provenance value cap stores the Workiz text in the primary", () => {
    const formRef: FormRef = { current: null };
    const path = "septicTank.septicTankComments";
    const { result } = renderHook(() => useProvenance(path), {
      wrapper: makeWrapper({
        formRef,
        patch: (f) => {
          f.septicTank.septicTankComments = "x".repeat(4990);
        },
        initial: { [`secondary.${path}`]: workiz("Roots at outlet.") },
      }),
    });
    act(() => result.current.acceptSecondary(path));
    expect((formRef.current?.getValues(path) as string).length).toBe(4990 + 2 + 16);
    expect(result.current.get(path)?.value).toBe("Roots at outlet.");
  });

  it("dismissSecondary removes only the secondary key and persists", async () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.sellerName"), {
      wrapper: makeWrapper({
        formRef,
        initial: {
          "facilityInfo.sellerName": entry(),
          "secondary.facilityInfo.sellerName": workiz("Test Client"),
        },
      }),
    });
    act(() => result.current.dismissSecondary("facilityInfo.sellerName"));
    expect(result.current.getSecondary("facilityInfo.sellerName")).toBeUndefined();
    expect(result.current.entry).toBeDefined();
    await act(async () => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(lastPatchBody().fieldProvenance["secondary.facilityInfo.sellerName"]).toBeUndefined();
  });

  it("read-only: accept and dismiss are no-ops", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.sellerName"), {
      wrapper: makeWrapper({
        formRef,
        readOnly: true,
        initial: { "secondary.facilityInfo.sellerName": workiz("Test Client") },
      }),
    });
    act(() => result.current.acceptSecondary("facilityInfo.sellerName"));
    act(() => result.current.dismissSecondary("facilityInfo.sellerName"));
    expect(formRef.current?.getValues("facilityInfo.sellerName")).toBe("");
    expect(result.current.getSecondary("facilityInfo.sellerName")).toBeDefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("acceptSecondary without a secondary does nothing", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance("facilityInfo.sellerName"), {
      wrapper: makeWrapper({ formRef }),
    });
    act(() => result.current.acceptSecondary("facilityInfo.sellerName"));
    expect(result.current.entry).toBeUndefined();
  });

  it("the no-op context exposes the three methods", () => {
    expect(NOOP_PROVENANCE.getSecondary("facilityInfo.sellerName")).toBeUndefined();
    expect(() => NOOP_PROVENANCE.acceptSecondary("x")).not.toThrow();
    expect(() => NOOP_PROVENANCE.dismissSecondary("x")).not.toThrow();
  });
});

describe("parked on-site FieldCall answer", () => {
  const FIELD = "septicTank.tanks.0.tankCapacity";
  const onsite = entry({
    source: "fieldcall",
    value: "1000",
    confidence: 1,
    explanation: "From the FieldCall on-site checklist (J260176)",
    recordId: "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
  });
  const parked = {
    ...entry({ source: "permit", state: "suggested", value: "1500", confidence: 1 }),
    prior: onsite,
  };
  const tank = { ...createEmptyTank(), tankCapacity: "1000" };

  it("dismiss restores the on-site entry verbatim and keeps the form value", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(FIELD), {
      wrapper: makeWrapper({ formRef, tanks: [tank], initial: { [FIELD]: parked } }),
    });
    act(() => result.current.dismissSuggestion(FIELD));
    expect(result.current.entry).toEqual(onsite);
    expect(formRef.current?.getValues(FIELD as never)).toBe("1000");
  });

  it("accept writes the permit value as a plain prefilled permit entry with no prior", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(FIELD), {
      wrapper: makeWrapper({ formRef, tanks: [tank], initial: { [FIELD]: parked } }),
    });
    act(() => result.current.acceptSuggestion(FIELD));
    expect(formRef.current?.getValues(FIELD as never)).toBe("1500");
    expect(result.current.entry).toMatchObject({
      state: "prefilled",
      source: "permit",
      value: "1500",
    });
    expect(result.current.entry?.prior).toBeUndefined();
    expect(result.current.entry?.recordId).toBeUndefined();
  });
});

describe("accepting a permit size over an on-site 'can't tell' (review item 4)", () => {
  const CAP = "septicTank.tanks.0.tankCapacity";
  const BASIS = "septicTank.tanks.0.capacityBasis";
  const REASON = "septicTank.tanks.0.capacityNotDeterminedReason";
  const onsiteRecord = "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
  const onsite = (value: string) =>
    entry({
      source: "fieldcall",
      value,
      confidence: 1,
      explanation: "From the FieldCall on-site checklist (J260176)",
      recordId: onsiteRecord,
    });
  const undeterminedTank = {
    ...createEmptyTank(),
    tankCapacity: "",
    capacityBasis: "not_determined",
    capacityNotDeterminedReason: "Could not be determined on site",
  };
  const capChip = entry({ source: "permit", state: "suggested", value: "1000", confidence: 1 });
  const basisChip = {
    ...entry({ source: "permit", state: "suggested", value: "permit_document", confidence: 1 }),
    prior: onsite("not_determined"),
  };
  const setup = (initial: FieldProvenance) => {
    const formRef: FormRef = { current: null };
    const hook = renderHook(() => useProvenance(CAP), {
      wrapper: makeWrapper({ formRef, tanks: [undeterminedTank], initial }),
    });
    return { formRef, ...hook };
  };

  it("accepting the capacity chip also takes the basis chip, so no contradictory pair is saved", () => {
    const { formRef, result } = setup({
      [CAP]: capChip,
      [BASIS]: basisChip,
      [REASON]: onsite("Could not be determined on site"),
    });
    act(() => result.current.acceptSuggestion(CAP));
    const tank = formRef.current?.getValues("septicTank.tanks.0");
    expect(tank).toMatchObject({ tankCapacity: "1000", capacityBasis: "permit_document" });
    expect(tank?.capacityNotDeterminedReason).toBe("");
    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    const saved = lastPatchBody().fieldProvenance;
    expect(saved[CAP]).toMatchObject({ state: "prefilled", value: "1000" });
    expect(saved[BASIS]).toMatchObject({
      state: "prefilled",
      value: "permit_document",
      source: "permit",
    });
    expect(saved[BASIS]).not.toHaveProperty("prior");
    expect(saved).not.toHaveProperty(REASON);
  });

  it("with only the capacity chip pending, the basis still leaves 'not determined' (permit document)", () => {
    const { formRef, result } = setup({ [CAP]: capChip, [BASIS]: onsite("not_determined") });
    act(() => result.current.acceptSuggestion(CAP));
    expect(formRef.current?.getValues("septicTank.tanks.0")).toMatchObject({
      tankCapacity: "1000",
      capacityBasis: "permit_document",
    });
    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    expect(lastPatchBody().fieldProvenance[BASIS]).toMatchObject({
      state: "prefilled",
      value: "permit_document",
    });
  });

  it("dismissing both chips restores the on-site 'not determined' basis and leaves the size empty", () => {
    const { formRef, result } = setup({ [CAP]: capChip, [BASIS]: basisChip });
    act(() => result.current.dismissSuggestion(CAP));
    act(() => result.current.dismissSuggestion(BASIS));
    expect(result.current.get(BASIS)).toEqual(onsite("not_determined"));
    expect(result.current.get(CAP)).toBeUndefined();
    expect(formRef.current?.getValues("septicTank.tanks.0")).toMatchObject({
      tankCapacity: "",
      capacityBasis: "not_determined",
    });
  });

  it("accepting a capacity on a tank whose basis is not 'not determined' leaves the basis alone", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(CAP), {
      wrapper: makeWrapper({
        formRef,
        tanks: [{ ...createEmptyTank(), capacityBasis: "estimate" }],
        initial: { [CAP]: capChip },
      }),
    });
    act(() => result.current.acceptSuggestion(CAP));
    expect(formRef.current?.getValues("septicTank.tanks.0.capacityBasis")).toBe("estimate");
  });
});

describe("the saved size, basis and reason always agree after an accept (fix round 3, item 4b)", () => {
  const CAP = "septicTank.tanks.0.tankCapacity";
  const BASIS = "septicTank.tanks.0.capacityBasis";
  const REASON = "septicTank.tanks.0.capacityNotDeterminedReason";
  const chip = (value: string) =>
    entry({ source: "permit", state: "suggested", value, confidence: 1 });
  const onsiteReason = entry({
    source: "fieldcall",
    value: "Could not be determined on site",
    explanation: "From the FieldCall on-site checklist (J260176)",
    recordId: "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
  });
  const undetermined = {
    ...createEmptyTank(),
    tankCapacity: "",
    capacityBasis: "not_determined",
    capacityNotDeterminedReason: "Could not be determined on site",
  };
  const pdfOf = (formRef: FormRef) => {
    const data = formRef.current?.getValues() as InspectionFormData;
    return mapFormDataToFields(data);
  };
  const setup = (initial: FieldProvenance, path: string) => {
    const formRef: FormRef = { current: null };
    const hook = renderHook(() => useProvenance(path), {
      wrapper: makeWrapper({ formRef, tanks: [undetermined], initial }),
    });
    return { formRef, ...hook };
  };

  it("accepting only the basis chip clears the reason the PDF prints", () => {
    const { formRef, result } = setup(
      { [BASIS]: chip("permit_document"), [REASON]: onsiteReason },
      BASIS,
    );
    act(() => result.current.acceptSuggestion(BASIS));
    expect(formRef.current?.getValues(REASON)).toBe("");
    const pdf = pdfOf(formRef);
    expect(pdf.textFields.capacityNotDeterminedReason).toBe("");
    expect(pdf.checkboxFields.capacityBasisPermit).toBe(true);
    expect(pdf.checkboxFields.capacityBasisNotDetermined).toBe(false);
    act(() => {
      vi.advanceTimersByTime(PROVENANCE_SAVE_DEBOUNCE_MS);
    });
    const saved = lastPatchBody().fieldProvenance;
    expect(saved[BASIS]).toMatchObject({ state: "prefilled", value: "permit_document" });
    expect(saved).not.toHaveProperty(REASON);
  });

  it("accepting the capacity chip after the on-site basis was edited away and back: size, basis and reason agree in the PDF", () => {
    const edited = entry({
      source: "fieldcall",
      state: "edited",
      value: "not_determined",
      recordId: "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
    });
    const { formRef, result } = setup(
      { [CAP]: chip("1000"), [BASIS]: edited, [REASON]: onsiteReason },
      CAP,
    );
    act(() => result.current.acceptSuggestion(CAP));
    const pdf = pdfOf(formRef);
    expect(pdf.textFields.tankCapacity).toBe("1000");
    expect(pdf.textFields.capacityNotDeterminedReason).toBe("");
    expect(pdf.checkboxFields.capacityBasisNotDetermined).toBe(false);
    expect(pdf.checkboxFields.capacityBasisPermit).toBe(true);
  });

  it("a hand-chosen 'Not determined' (no provenance for it) is handled the same way", () => {
    const { formRef, result } = setup({ [CAP]: chip("1000") }, CAP);
    act(() => result.current.acceptSuggestion(CAP));
    const pdf = pdfOf(formRef);
    expect(pdf.textFields.tankCapacity).toBe("1000");
    expect(pdf.textFields.capacityNotDeterminedReason).toBe("");
    expect(pdf.checkboxFields.capacityBasisNotDetermined).toBe(false);
  });

  it("accepting a basis chip on a tank whose reason is empty changes nothing else", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(BASIS), {
      wrapper: makeWrapper({
        formRef,
        tanks: [{ ...createEmptyTank(), capacityBasis: "estimate" }],
        initial: { [BASIS]: chip("permit_document") },
      }),
    });
    act(() => result.current.acceptSuggestion(BASIS));
    expect(formRef.current?.getValues(BASIS)).toBe("permit_document");
    expect(formRef.current?.getValues(REASON)).toBe("");
  });
});

describe("dismissing a chip that parked the tech's warning (fix round 3, item 5b)", () => {
  const PATH_ = "facilityInfo.waterSource";
  const warnOnly = entry({
    source: "fieldcall",
    state: "suggested",
    kind: "warning",
    value: "",
    explanation: "Tech couldn't tell the water source on site",
    recordId: "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13",
  });
  it("brings the warning-only entry back instead of deleting everything", () => {
    const formRef: FormRef = { current: null };
    const chip = {
      ...entry({ source: "permit", state: "suggested", value: "municipal", confidence: 0.5 }),
      warning: warnOnly.explanation,
      prior: warnOnly,
    };
    const { result } = renderHook(() => useProvenance(PATH_), {
      wrapper: makeWrapper({ formRef, initial: { [PATH_]: chip } }),
    });
    act(() => result.current.dismissSuggestion(PATH_));
    expect(result.current.get(PATH_)).toEqual(warnOnly);
  });
});

describe("editing an on-site FieldCall answer (review item 11)", () => {
  const FIELD = "septicTank.tanks.0.tankCapacity";
  const recordId = "fcp-item:89a76781-fbc6-4d9c-b5c7-9cd0d2e3cd13";
  const onsite = entry({
    source: "fieldcall",
    value: "1000",
    confidence: 1,
    explanation: "From the FieldCall on-site checklist (J260176)",
    recordId,
    sourceUrl: "https://fcp.example.test/jobs/abc",
  });

  it("marks it edited and keeps its record id, source and link (so the server accepts the save)", () => {
    const formRef: FormRef = { current: null };
    const { result } = renderHook(() => useProvenance(FIELD), {
      wrapper: makeWrapper({
        formRef,
        tanks: [{ ...createEmptyTank(), tankCapacity: "1000" }],
        initial: { [FIELD]: onsite },
      }),
    });
    act(() => {
      formRef.current?.setValue(FIELD as never, "1250" as never, { shouldDirty: true });
    });
    expect(result.current.entry).toMatchObject({
      state: "edited",
      source: "fieldcall",
      recordId,
      sourceUrl: "https://fcp.example.test/jobs/abc",
      value: "1000",
    });
  });
});
