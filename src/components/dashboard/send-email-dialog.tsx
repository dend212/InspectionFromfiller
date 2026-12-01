"use client";

import { Loader2, Mail } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ImportSource } from "@/lib/fieldcall/import-source";

function newSendId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function")
    globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

interface EmailHistoryEntry {
  id: string;
  recipientEmail: string;
  subject: string;
  sentAt: string;
  senderName: string;
}

interface SendEmailDialogProps {
  inspectionId: string;
  facilityAddress: string | null;
  customerEmail: string | null;
  importSource?: ImportSource | null;
  fcpJobNumber?: string | null;
  /** The email field's provenance says the address came from FieldCall (not typed later) */
  customerEmailFromFieldcall?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  summaryUrl?: string | null;
  onSent?: () => void;
}

export function SendEmailDialog({
  inspectionId,
  facilityAddress,
  customerEmail,
  importSource,
  fcpJobNumber,
  customerEmailFromFieldcall = false,
  open,
  onOpenChange,
  summaryUrl,
  onSent,
}: SendEmailDialogProps) {
  const [recipientEmail, setRecipientEmail] = useState(customerEmail ?? "");
  const [subject, setSubject] = useState(
    `Inspection Report - ${facilityAddress || "Property Inspection"}`,
  );
  const [personalNote, setPersonalNote] = useState("");
  const [gate, setGate] = useState<{ code: string; message: string } | null>(null);
  const [sendAnyway, setSendAnyway] = useState(false);
  const [sendId, setSendId] = useState(newSendId);
  const [isSending, setIsSending] = useState(false);
  const [emailHistory, setEmailHistory] = useState<EmailHistoryEntry[]>([]);

  const isSummaryMode = !!summaryUrl;

  // Reset fields and fetch history when dialog opens
  useEffect(() => {
    if (open) {
      setRecipientEmail(customerEmail ?? "");
      setSubject(
        isSummaryMode
          ? `Inspection Summary - ${facilityAddress || "Property Inspection"}`
          : `Inspection Report - ${facilityAddress || "Property Inspection"}`,
      );
      setPersonalNote("");
      setIsSending(false);
      setGate(null);
      setSendAnyway(false);
      setSendId(newSendId());

      // Fetch send history
      fetch(`/api/inspections/${inspectionId}/emails`)
        .then((res) => (res.ok ? res.json() : []))
        .then((data: EmailHistoryEntry[]) => setEmailHistory(data))
        .catch(() => setEmailHistory([]));
    }
  }, [open, inspectionId, customerEmail, facilityAddress, isSummaryMode]);

  const isValidEmail = recipientEmail.includes("@") && recipientEmail.trim().length > 0;

  // Compose preview body (matches server template)
  const addressLine = facilityAddress || "the inspected property";
  const notePart = personalNote ? `${personalNote}\n\n` : "";
  const previewBody = isSummaryMode
    ? `Dear Customer,

Your inspection summary for ${addressLine} is ready. You can view it here:

${summaryUrl}

${notePart}This link includes your inspection report download and a summary of findings.

If you have any questions, please don't hesitate to contact us.

Best regards,
SewerTime Septic`
    : `Dear Customer,

Please find attached your inspection report for ${addressLine}.

${notePart}If you have any questions about this report, please don't hesitate to contact us.

Best regards,
SewerTime Septic`;

  const handleSend = async () => {
    if (!isValidEmail || isSending) return;
    setIsSending(true);

    try {
      const res = await fetch(`/api/inspections/${inspectionId}/send-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientEmail: recipientEmail.trim(),
          subject,
          personalNote: personalNote.trim() || undefined,
          summaryUrl: summaryUrl || undefined,
          sendId,
          ...(gate && sendAnyway ? { confirmUnpaid: true } : {}),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (
          res.status === 409 &&
          ["payment_owed", "no_invoice", "payment_unknown"].includes(data.code)
        ) {
          setGate({ code: data.code, message: data.error });
          setSendAnyway(false);
          return;
        }
        if (
          typeof data.error === "string" &&
          ((res.status >= 400 && res.status < 500) || res.status === 502)
        )
          setSendId(newSendId());
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Could not confirm the email was sent. Please retry without changing its contents.",
        );
      }

      setSendId(newSendId());
      onSent?.();
      const result = await res.json().catch(() => ({}));
      const message = `Report sent successfully to ${recipientEmail.trim()}`;
      if (result.historySaved === false)
        toast.success(message, {
          description:
            "The send history could not be saved. Retry in FieldCall may be unavailable.",
        });
      else toast.success(message);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send email");
    } finally {
      setIsSending(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-xl max-h-[90vh] overflow-y-auto overflow-x-hidden">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Mail className="size-5" />
            {isSummaryMode ? "Send Summary Link" : "Send Report to Customer"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {isSummaryMode
              ? "Send the inspection summary page link to the customer."
              : "Send the finalized inspection report as a PDF attachment."}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-4 min-w-0">
          {/* Recipient Email */}
          <div className="space-y-2">
            <Label htmlFor="recipient-email">Recipient Email</Label>
            <Input
              id="recipient-email"
              type="email"
              value={recipientEmail}
              onChange={(e) => setRecipientEmail(e.target.value)}
              placeholder="customer@example.com"
            />
            {importSource &&
              customerEmail &&
              (importSource !== "fieldcall" || customerEmailFromFieldcall) && (
                <p className="text-xs text-amber-600">
                  {importSource === "fieldcall"
                    ? `Pre-filled from FieldCall${fcpJobNumber ? ` job ${fcpJobNumber}` : ""}`
                    : "Pre-filled from Workiz job"}
                </p>
              )}
          </div>

          {/* Subject */}
          <div className="space-y-2">
            <Label htmlFor="email-subject">Subject</Label>
            <Input
              id="email-subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>

          {/* Personal Note */}
          <div className="space-y-2">
            <Label htmlFor="personal-note">Personal Note (optional)</Label>
            <Textarea
              id="personal-note"
              value={personalNote}
              onChange={(e) => setPersonalNote(e.target.value)}
              placeholder="Add a personal note (optional)"
              rows={3}
            />
          </div>

          {gate && (
            <div
              role="alert"
              className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900"
            >
              <p>{gate.message}</p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={sendAnyway}
                  onChange={(e) => setSendAnyway(e.target.checked)}
                />{" "}
                Send anyway
              </label>
            </div>
          )}
          {/* Email Preview */}
          <div className="space-y-2 min-w-0">
            <Label>Email Preview</Label>
            <div className="min-w-0 max-w-full rounded-md border bg-muted/30 p-4 text-sm whitespace-pre-wrap break-all [overflow-wrap:anywhere] text-muted-foreground">
              {previewBody}
            </div>
          </div>

          {/* Send History */}
          {emailHistory.length > 0 && (
            <div className="space-y-2">
              <Label className="text-muted-foreground">Previously Sent</Label>
              <div className="space-y-1">
                {emailHistory.map((entry) => (
                  <p key={entry.id} className="text-xs text-muted-foreground">
                    {new Date(entry.sentAt).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}{" "}
                    to {entry.recipientEmail}
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>

        <AlertDialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSending}>
            Cancel
          </Button>
          <Button
            onClick={handleSend}
            disabled={!isValidEmail || isSending || (!!gate && !sendAnyway)}
          >
            {isSending ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />}
            Send Email
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
