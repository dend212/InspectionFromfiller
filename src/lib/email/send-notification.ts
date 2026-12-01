import { Resend } from "resend";
import { getAppUrl } from "@/lib/app-url";
import { describeSendFailure } from "@/lib/email/send-result";

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

/**
 * Send an email notification to the admin when a new inspection is submitted.
 *
 * Fire-and-forget: logs and returns silently on failure. That includes a send Resend rejects without
 * throwing (it resolves with an error object); only the error name and message are logged, never the
 * admin address.
 * Gracefully degrades when RESEND_API_KEY or ADMIN_NOTIFICATION_EMAIL
 * are not configured (skips sending with a console log).
 */
export async function sendSubmissionNotification(
  inspectionId: string,
  facilityName: string | null,
  inspectorName: string | null,
) {
  const adminEmail = process.env.ADMIN_NOTIFICATION_EMAIL;
  if (!resend || !adminEmail) {
    console.log(
      "Email notification skipped: RESEND_API_KEY or ADMIN_NOTIFICATION_EMAIL not configured",
    );
    return;
  }

  try {
    const result = await resend.emails.send({
      from: `SewerTime Inspections <${process.env.EMAIL_FROM_ADDRESS || "onboarding@resend.dev"}>`,
      to: adminEmail,
      subject: `New Inspection Submitted: ${facilityName || "Untitled"}`,
      text: [
        "A new inspection has been submitted for review.",
        "",
        `Facility: ${facilityName || "Untitled"}`,
        inspectorName ? `Inspector: ${inspectorName}` : "",
        "",
        `Review it here: ${getAppUrl()}/review/${inspectionId}`,
      ]
        .filter(Boolean)
        .join("\n"),
    });
    const failure = describeSendFailure(result);
    if (failure) {
      console.error("Failed to send submission notification:", failure.name, failure.reason);
    }
  } catch (err) {
    // Fire-and-forget: log but don't throw
    console.error("Failed to send submission notification:", err);
  }
}
