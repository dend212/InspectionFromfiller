import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaGallery } from "@/components/inspection/media-gallery";
import { StepGeneralTreatment } from "@/components/inspection/step-general-treatment";
import { Form } from "@/components/ui/form";
import { getDefaultFormValues } from "@/lib/validators/inspection";
import type { InspectionFormData } from "@/types/inspection";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/inspection/photo-capture", () => ({ PhotoCapture: () => <div /> }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MediaGallery loading state", () => {
  const props = { inspectionId: "insp-1", media: [], onDelete: () => {} };

  it("shows a loading message and not 'No photos yet' while the first fetch is running", () => {
    render(<MediaGallery {...props} loading />);
    expect(screen.getByText("Loading photos…")).toBeInTheDocument();
    expect(screen.queryByText("No photos yet")).not.toBeInTheDocument();
  });

  it("shows 'No photos yet' once loading is over and there is nothing", () => {
    render(<MediaGallery {...props} loading={false} />);
    expect(screen.getByText("No photos yet")).toBeInTheDocument();
    expect(screen.queryByText("Loading photos…")).not.toBeInTheDocument();
  });

  it("still shows 'No photos yet' for a caller that does not pass loading", () => {
    render(<MediaGallery {...props} />);
    expect(screen.getByText("No photos yet")).toBeInTheDocument();
  });
});

describe("a step gallery waits for the first media fetch", () => {
  function Harness() {
    const form = useForm<InspectionFormData>({
      defaultValues: getDefaultFormValues("Tech") as unknown as InspectionFormData,
    });
    return (
      <Form {...form}>
        <StepGeneralTreatment inspectionId="insp-1" />
      </Form>
    );
  }

  it("no 'No photos yet' before the fetch finishes, then it shows after an empty answer", async () => {
    let finish: (v: unknown) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    );
    render(<Harness />);
    expect(screen.queryByText("No photos yet")).not.toBeInTheDocument();
    expect(screen.getByText("Loading photos…")).toBeInTheDocument();
    finish({ ok: true, json: async () => [] });
    expect(await screen.findByText("No photos yet")).toBeInTheDocument();
    expect(screen.queryByText("Loading photos…")).not.toBeInTheDocument();
  });

  it("a failed fetch also ends the loading state instead of spinning forever", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    render(<Harness />);
    await waitFor(() => expect(screen.queryByText("Loading photos…")).not.toBeInTheDocument());
  });
});
