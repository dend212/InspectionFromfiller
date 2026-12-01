import { z } from "zod";

const emailCheck = z.string().max(254).email();

/**
 * An email from FieldCall is used only exactly as sent: plain ASCII and a valid address. Anything else
 * is treated as absent, never rewritten (folding "user@żabka.pl" to "user@zabka.pl" would be a
 * different, valid address).
 */
export function usableEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim();
  if (!email || !/^[\x21-\x7e]+$/.test(email)) return null;
  return emailCheck.safeParse(email).success ? email : null;
}
