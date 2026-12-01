import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────────────────

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { toast } from "sonner";
import { SendEmailDialog } from "@/components/dashboard/send-email-dialog";

// ── Helpers ────────────────────────────────────────────────────────────────────

const defaultProps = {
  inspectionId: "insp-1",
  facilityAddress: "123 Main St",
  customerEmail: "customer@example.com",
  open: true,
  onOpenChange: vi.fn(),
};

// ── Tests ──────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([]),
    }),
  );
});

describe("SendEmailDialog", () => {
  describe("rendering", () => {
    it("renders without crashing when open", () => {
      render(<SendEmailDialog {...defaultProps} />);
      expect(screen.getByText("Send Report to Customer")).toBeInTheDocument();
    });

    it("renders recipient email field pre-filled", () => {
      render(<SendEmailDialog {...defaultProps} />);
      expect(screen.getByLabelText("Recipient Email")).toHaveValue("customer@example.com");
    });

    it("tells where the email came from: FieldCall job number", () => {
      render(
        <SendEmailDialog
          {...defaultProps}
          importSource="fieldcall"
          fcpJobNumber="J260176"
          customerEmailFromFieldcall
        />,
      );
      expect(screen.getByText("Pre-filled from FieldCall job J260176")).toBeInTheDocument();
    });

    it("does NOT say 'from FieldCall' when the email was typed later (the field's provenance says otherwise)", () => {
      render(<SendEmailDialog {...defaultProps} importSource="fieldcall" fcpJobNumber="J260176" />);
      expect(screen.queryByText(/Pre-filled from/)).toBeNull();
      render(
        <SendEmailDialog
          {...defaultProps}
          importSource="fieldcall"
          fcpJobNumber="J260176"
          customerEmailFromFieldcall={false}
        />,
      );
      expect(screen.queryByText(/Pre-filled from/)).toBeNull();
    });

    it("FieldCall without a job number still says FieldCall", () => {
      render(
        <SendEmailDialog
          {...defaultProps}
          importSource="fieldcall"
          fcpJobNumber={null}
          customerEmailFromFieldcall
        />,
      );
      expect(screen.getByText("Pre-filled from FieldCall")).toBeInTheDocument();
    });

    it("keeps the Workiz wording for Workiz imports", () => {
      render(<SendEmailDialog {...defaultProps} importSource="workiz" />);
      expect(screen.getByText("Pre-filled from Workiz job")).toBeInTheDocument();
      // Workiz keeps its wording whatever the FieldCall flag says
      render(
        <SendEmailDialog
          {...defaultProps}
          importSource="workiz"
          customerEmailFromFieldcall={false}
        />,
      );
      expect(screen.getAllByText("Pre-filled from Workiz job")).toHaveLength(2);
    });

    it("says nothing for a hand-made inspection or when there is no email", () => {
      const { rerender } = render(<SendEmailDialog {...defaultProps} importSource={null} />);
      expect(screen.queryByText(/Pre-filled from/)).toBeNull();
      rerender(
        <SendEmailDialog
          {...defaultProps}
          importSource="fieldcall"
          customerEmail={null}
          customerEmailFromFieldcall
        />,
      );
      expect(screen.queryByText(/Pre-filled from/)).toBeNull();
    });

    it("renders subject field with address", () => {
      render(<SendEmailDialog {...defaultProps} />);
      expect(screen.getByLabelText("Subject")).toHaveValue("Inspection Report - 123 Main St");
    });

    it("uses fallback subject when address is null", () => {
      render(<SendEmailDialog {...defaultProps} facilityAddress={null} />);
      expect(screen.getByLabelText("Subject")).toHaveValue(
        "Inspection Report - Property Inspection",
      );
    });

    it("renders personal note field", () => {
      render(<SendEmailDialog {...defaultProps} />);
      expect(screen.getByLabelText(/personal note/i)).toBeInTheDocument();
    });

    it("renders email preview", () => {
      render(<SendEmailDialog {...defaultProps} />);
      expect(screen.getByText(/dear customer/i)).toBeInTheDocument();
      expect(screen.getByText(/123 main st/i)).toBeInTheDocument();
    });

    it("renders cancel and send buttons", () => {
      render(<SendEmailDialog {...defaultProps} />);
      expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /send email/i })).toBeInTheDocument();
    });

    it("renders description text", () => {
      render(<SendEmailDialog {...defaultProps} />);
      expect(screen.getByText(/send the finalized inspection report/i)).toBeInTheDocument();
    });
  });

  describe("email validation", () => {
    it("disables send button when email is empty", async () => {
      render(<SendEmailDialog {...defaultProps} customerEmail="" />);

      expect(screen.getByRole("button", { name: /send email/i })).toBeDisabled();
    });

    it("disables send button when email has no @ sign", async () => {
      render(<SendEmailDialog {...defaultProps} customerEmail="notanemail" />);

      expect(screen.getByRole("button", { name: /send email/i })).toBeDisabled();
    });

    it("enables send button with valid email", () => {
      render(<SendEmailDialog {...defaultProps} />);

      expect(screen.getByRole("button", { name: /send email/i })).not.toBeDisabled();
    });
  });

  describe("form input", () => {
    it("allows editing recipient email", async () => {
      const user = userEvent.setup();
      render(<SendEmailDialog {...defaultProps} />);

      const input = screen.getByLabelText("Recipient Email");
      await user.clear(input);
      await user.type(input, "new@example.com");

      expect(input).toHaveValue("new@example.com");
    });

    it("allows editing subject", async () => {
      const user = userEvent.setup();
      render(<SendEmailDialog {...defaultProps} />);

      const input = screen.getByLabelText("Subject");
      await user.clear(input);
      await user.type(input, "Custom Subject");

      expect(input).toHaveValue("Custom Subject");
    });

    it("allows editing personal note", async () => {
      const user = userEvent.setup();
      render(<SendEmailDialog {...defaultProps} />);

      const textarea = screen.getByLabelText(/personal note/i);
      await user.type(textarea, "Thank you for your business!");

      expect(textarea).toHaveValue("Thank you for your business!");
    });
  });

  describe("sending email", () => {
    it("calls send-email API on submit", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) }) // history fetch
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) }), // send
      );

      const user = userEvent.setup();
      const onOpenChange = vi.fn();
      render(<SendEmailDialog {...defaultProps} onOpenChange={onOpenChange} />);

      await user.click(screen.getByRole("button", { name: /send email/i }));

      await waitFor(() => {
        expect(fetch).toHaveBeenCalledWith(
          "/api/inspections/insp-1/send-email",
          expect.objectContaining({
            method: "POST",
            body: expect.stringContaining("customer@example.com"),
          }),
        );
      });
    });

    it("shows success toast after sending", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) })
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) }),
      );

      const user = userEvent.setup();
      render(<SendEmailDialog {...defaultProps} />);

      await user.click(screen.getByRole("button", { name: /send email/i }));

      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("customer@example.com"));
      });
    });

    it("closes dialog after successful send", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) })
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({}) }),
      );

      const onOpenChange = vi.fn();
      const user = userEvent.setup();
      render(<SendEmailDialog {...defaultProps} onOpenChange={onOpenChange} />);

      await user.click(screen.getByRole("button", { name: /send email/i }));

      await waitFor(() => {
        expect(onOpenChange).toHaveBeenCalledWith(false);
      });
    });

    it("shows error toast on failure", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve([]) })
          .mockResolvedValueOnce({
            ok: false,
            json: () => Promise.resolve({ error: "PDF not found" }),
          }),
      );

      const user = userEvent.setup();
      render(<SendEmailDialog {...defaultProps} />);

      await user.click(screen.getByRole("button", { name: /send email/i }));

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith("PDF not found");
      });
    });
  });

  describe("email history", () => {
    it("fetches email history when dialog opens", () => {
      render(<SendEmailDialog {...defaultProps} />);

      expect(fetch).toHaveBeenCalledWith("/api/inspections/insp-1/emails");
    });

    it("renders email history when present", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: () =>
            Promise.resolve([
              {
                id: "e1",
                recipientEmail: "sent@example.com",
                subject: "Report",
                sentAt: "2024-01-15T10:00:00Z",
                senderName: "Admin",
              },
            ]),
        }),
      );

      render(<SendEmailDialog {...defaultProps} />);

      await waitFor(() => {
        expect(screen.getByText(/previously sent/i)).toBeInTheDocument();
        expect(screen.getByText(/sent@example.com/i)).toBeInTheDocument();
      });
    });
  });

  describe("cancel", () => {
    it("calls onOpenChange(false) when cancel is clicked", async () => {
      const onOpenChange = vi.fn();
      const user = userEvent.setup();
      render(<SendEmailDialog {...defaultProps} onOpenChange={onOpenChange} />);

      await user.click(screen.getByRole("button", { name: /cancel/i }));

      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  describe("closed state", () => {
    it("does not render content when closed", () => {
      render(<SendEmailDialog {...defaultProps} open={false} />);

      expect(screen.queryByText("Send Report to Customer")).not.toBeInTheDocument();
    });
  });
});

it("asks for confirmation and reuses the send id", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => [] })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ code: "payment_owed", error: "Payment is owed." }),
    })
    .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetcher);
  const onSent = vi.fn();
  render(<SendEmailDialog {...defaultProps} onSent={onSent} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /send email/i }));
  expect(await screen.findByText("Payment is owed.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /send email/i })).toBeDisabled();
  await user.click(screen.getByLabelText("Send anyway"));
  await user.click(screen.getByRole("button", { name: /send email/i }));
  await waitFor(() => expect(onSent).toHaveBeenCalledOnce());
  const first = JSON.parse(fetcher.mock.calls[1][1].body);
  const second = JSON.parse(fetcher.mock.calls[2][1].body);
  expect(first.sendId).toMatch(/^[0-9a-f-]{36}$/);
  expect(second.sendId).toBe(first.sendId);
  expect(second.confirmUnpaid).toBe(true);
});

it("replaces the send id after a send error", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => [] })
    .mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ error: "Try again" }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetcher);
  render(<SendEmailDialog {...defaultProps} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /send email/i }));
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  await user.click(screen.getByRole("button", { name: /send email/i }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  expect(JSON.parse(fetcher.mock.calls[1][1].body).sendId).not.toBe(
    JSON.parse(fetcher.mock.calls[2][1].body).sendId,
  );
});

it("clears the payment prompt when reopened", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => [] })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ code: "no_invoice", error: "No invoice." }),
    })
    .mockResolvedValue({ ok: true, json: async () => [] });
  vi.stubGlobal("fetch", fetcher);
  const { rerender } = render(<SendEmailDialog {...defaultProps} />);
  await userEvent.setup().click(screen.getByRole("button", { name: /send email/i }));
  expect(await screen.findByText("No invoice.")).toBeInTheDocument();
  rerender(<SendEmailDialog {...defaultProps} open={false} />);
  rerender(<SendEmailDialog {...defaultProps} open />);
  await waitFor(() => expect(screen.queryByText("No invoice.")).toBeNull());
});

it("keeps the send id after an ambiguous gateway failure", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => [] })
    .mockResolvedValueOnce({
      ok: false,
      status: 504,
      json: async () => {
        throw new Error("not JSON");
      },
    })
    .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetcher);
  render(<SendEmailDialog {...defaultProps} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /send email/i }));
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  await user.click(screen.getByRole("button", { name: /send email/i }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  expect(JSON.parse(fetcher.mock.calls[1][1].body).sendId).toBe(
    JSON.parse(fetcher.mock.calls[2][1].body).sendId,
  );
});

it("generates a send id when randomUUID is unavailable", async () => {
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array) => {
      bytes.fill(7);
      return bytes;
    },
  });
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
  vi.stubGlobal("fetch", fetcher);
  render(<SendEmailDialog {...defaultProps} />);
  await userEvent.setup().click(screen.getByRole("button", { name: /send email/i }));
  const call = fetcher.mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(call![1].body).sendId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  vi.unstubAllGlobals();
});

it("keeps the send id after a non-JSON 502", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => [] })
    .mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("invalid");
      },
    })
    .mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetcher);
  render(<SendEmailDialog {...defaultProps} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /send email/i }));
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  await user.click(screen.getByRole("button", { name: /send email/i }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  expect(JSON.parse(fetcher.mock.calls[1][1].body).sendId).toBe(
    JSON.parse(fetcher.mock.calls[2][1].body).sendId,
  );
});
