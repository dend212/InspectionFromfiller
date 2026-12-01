import { describe, expect, it, vi } from "vitest";
import { describeSendFailure, failedSendResponse } from "../send-result";

describe("describeSendFailure", () => {
  it("returns null when Resend returned a message id", () => {
    expect(describeSendFailure({ data: { id: "e1" }, error: null })).toBeNull();
  });

  it("returns the error name and message when Resend returned an error", () => {
    expect(
      describeSendFailure({ data: null, error: { name: "validation_error", message: "bad to" } }),
    ).toEqual({ name: "validation_error", reason: "bad to" });
  });

  it("treats a missing id with no error as a failure", () => {
    expect(describeSendFailure({ data: null, error: null })).toEqual({
      name: "no_message_id",
      reason: "no confirmation from the email service",
    });
    expect(describeSendFailure({ data: {}, error: null })?.name).toBe("no_message_id");
  });
});

describe("failedSendResponse", () => {
  it("returns null on success", () => {
    expect(failedSendResponse({ data: { id: "e1" }, error: null })).toBeNull();
  });

  it("returns a safe 502 without exposing the provider message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = failedSendResponse(
      { data: null, error: { name: "x", message: "nope" } },
      "send-summary-email",
    );
    expect(res?.status).toBe(502);
    expect(await res?.json()).toEqual({
      error: "Failed to send email (x). Please try again.",
    });
    expect(JSON.stringify(spy.mock.calls)).not.toContain("nope");
    expect(JSON.stringify(spy.mock.calls)).toContain("[send-summary-email]");
    spy.mockRestore();
  });
});
