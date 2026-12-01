export type ImportSource = "fieldcall" | "workiz";

/** Which system an inspection was imported from; FieldCall wins when both ids are set. Browser-safe. */
export function importSourceOf(row: {
  workizJobId?: string | null;
  fcpJobId?: string | null;
}): ImportSource | null {
  if (row.fcpJobId) return "fieldcall";
  if (row.workizJobId) return "workiz";
  return null;
}
