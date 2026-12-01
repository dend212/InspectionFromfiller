import type { FieldcallImporterRole } from "@/types/fieldcall-import";
import { usableEmail } from "./email";

export type InspectorChoice =
  | { kind: "self" }
  | { kind: "chosen"; id: string }
  | { kind: "required" }
  | { kind: "not_allowed" };

/**
 * field_tech: always themselves (naming anyone else is refused).
 * admin / office_staff: the requested id, else the configured default, else "required".
 * The id is only a request: the route re-validates it with resolveInspector.
 */
export function chooseInspector(args: {
  role: FieldcallImporterRole;
  userId: string;
  requestedId?: string;
  defaultInspectorId: string | null;
}): InspectorChoice {
  if (args.role === "field_tech") {
    if (args.requestedId && args.requestedId !== args.userId) return { kind: "not_allowed" };
    return { kind: "self" };
  }
  if (args.requestedId) return { kind: "chosen", id: args.requestedId };
  if (args.defaultInspectorId) return { kind: "chosen", id: args.defaultInspectorId };
  return { kind: "required" };
}

const norm = (email: string | null | undefined): string =>
  (usableEmail(email) ?? "").toLowerCase();

/** Lower-cased, trimmed email equality against any FieldCall tech email */
export function isOnJob(
  profileEmail: string | null,
  techs: ReadonlyArray<{ email: string }>,
): boolean {
  const mine = norm(profileEmail);
  if (!mine) return false;
  return techs.some((t) => norm(t.email) === mine);
}

/** "Mike Ruiz" → "Mike R."; a single word is kept; blanks dropped; de-duplicated in order */
export function shortNames(names: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const full of names) {
    const parts = full.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const short =
      parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
    const key = short.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(short);
  }
  return out;
}
