import { Badge } from "@/components/ui/badge";
import { FIELDCALL_BADGE_CLASS, WORKIZ_BADGE_CLASS } from "@/lib/constants/status";
import type { ImportSource } from "@/lib/fieldcall/import-source";

/** "FieldCall" (teal) or "Workiz" (amber) next to an inspection that was imported; nothing otherwise */
export function ImportSourceBadge({ source }: { source: ImportSource | null }) {
  if (source === "fieldcall") {
    return <Badge className={`${FIELDCALL_BADGE_CLASS} text-[10px] px-1.5 py-0`}>FieldCall</Badge>;
  }
  if (source === "workiz") {
    return <Badge className={`${WORKIZ_BADGE_CLASS} text-[10px] px-1.5 py-0`}>Workiz</Badge>;
  }
  return null;
}

export const importSourceName = (source: ImportSource): string =>
  source === "fieldcall" ? "FieldCall" : "Workiz";
