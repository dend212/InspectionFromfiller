import { NextResponse } from "next/server";

/**
 * The Resend SDK does not throw when the API rejects a send (bad recipient, rate limit, unverified
 * domain, outage). It resolves with { data: null, error }. Treat that, or a missing message id, as a
 * failed send so the email is never recorded as sent.
 */
type ResendSendResult = {
  data: { id?: string } | null;
  error: { name?: string; message?: string } | null;
};

/** Short, safe description of why a send failed, or null when it went through. */
export function describeSendFailure(
  result: ResendSendResult,
): { name: string; reason: string } | null {
  if (!result.error && result.data?.id) return null;
  return {
    name: result.error?.name ?? "no_message_id",
    reason: result.error?.message || "no confirmation from the email service",
  };
}

/**
 * For API routes: returns a 502 response when the send did not go through, otherwise null. Logs the
 * error name and message only, never the recipient or the API key.
 */
export function failedSendResponse(result: ResendSendResult): NextResponse | null {
  const failure = describeSendFailure(result);
  if (!failure) return null;
  console.error("Resend email rejected:", failure.name, failure.reason);
  return NextResponse.json({ error: `Failed to send email: ${failure.reason}` }, { status: 502 });
}
