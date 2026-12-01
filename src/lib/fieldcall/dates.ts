import { APP_TIME_ZONE } from "@/lib/constants/time-zone";

const DAY_MS = 86_400_000;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseYmd(date: string): Date | null {
  const m = YMD.exec(date);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return d.toISOString().slice(0, 10) === date ? d : null;
}

/** "YYYY-MM-DD" of `now` in America/Phoenix. */
export function phoenixDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** max(importSince, Phoenix today − 364 days). FieldCall refuses a since older than 365 days. */
export function effectiveSince(importSince: string, now: Date): string {
  const today = parseYmd(phoenixDate(now));
  if (!today) return importSince;
  const floor = new Date(today.getTime() - 364 * DAY_MS).toISOString().slice(0, 10);
  return importSince > floor ? importSince : floor;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-11" → "Thu Dec 11". Built from the date parts, so no time zone can shift the day. */
export function formatPickerDate(date: string | null): string {
  const d = date ? parseYmd(date) : null;
  if (!d) return "No date";
  return `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** ISO timestamp → "Dec 11, 10:42 AM" in America/Phoenix; invalid → "". */
export function formatPhoenixDateTime(iso: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: APP_TIME_ZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
    .format(new Date(t))
    .replace(/[  ]/g, " ");
}
