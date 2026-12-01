import type { User } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getUserRole } from "@/lib/supabase/auth-helpers";
import { createClient } from "@/lib/supabase/server";
import type { FieldcallImporterRole } from "@/types/fieldcall-import";

export type FieldcallImporterAuth =
  | { ok: true; user: User; role: FieldcallImporterRole }
  | { ok: false; response: NextResponse };

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Every FieldCall route: signed in (401), then admin, office_staff or field_tech (403). The role
 * comes from the session's access token on the server, never from the request body.
 */
export async function requireFieldcallImporter(): Promise<FieldcallImporterAuth> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE }),
    };
  }
  const role = await getUserRole(supabase);
  if (role !== "admin" && role !== "office_staff" && role !== "field_tech") {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE }),
    };
  }
  return { ok: true, user, role };
}

/**
 * The email Supabase Auth has verified for this session (server-side getUser(), never the profiles
 * row, which a signed-in user can edit). Lower-cased and trimmed; null when there is none or it was
 * never confirmed.
 */
export function verifiedSessionEmail(
  user: Pick<User, "email" | "email_confirmed_at">,
): string | null {
  if (!user.email_confirmed_at) return null;
  const email = (user.email ?? "").trim().toLowerCase();
  return email || null;
}

/**
 * The address a field tech is matched to FieldCall jobs by. It must not depend on a Supabase Auth
 * setting: BOTH the session's confirmed email AND the tech's own profiles.email (set by an admin when
 * the user was created, and not changeable from the browser) must be equal after trimming and
 * lower-casing. Null when they differ or either is missing.
 */
export function fieldTechEmail(
  user: Pick<User, "email" | "email_confirmed_at">,
  profileEmail: string | null | undefined,
): string | null {
  const session = verifiedSessionEmail(user);
  const profile = (profileEmail ?? "").trim().toLowerCase();
  if (!session || !profile || session !== profile) return null;
  return session;
}
