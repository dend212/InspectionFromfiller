import "server-only";
import { UUID_RE } from "./ids";

export interface FieldcallConfig {
  base: string;
  key: string;
  mediaOrigin: string;
  importSince: string;
  defaultInspectorId: string | null;
}

const KEY_RE = /^sk_live_[A-Za-z0-9_-]{16,200}$/;
const logged = new Set<string>();

export function __resetFieldcallConfigLogForTests(): void {
  logged.clear();
}

function reject(name: string, why: string): null {
  if (!logged.has(name)) {
    logged.add(name);
    console.error(`[fieldcall] ${name} rejected: ${why}`);
  }
  return null;
}

function httpsOrigin(name: string): string | null {
  const raw = (process.env[name] ?? "").trim().replace(/\/$/, "");
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && !u.username && !u.password && u.origin === raw) return raw;
  } catch {
    // fall through
  }
  return reject(name, "not an https origin");
}

function realDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * The FieldCall import settings, or null when any required one is missing or invalid (the
 * feature then reports "not configured"). Server-only; the key is read nowhere else and is
 * never logged. Each bad variable is logged once per process by name, never by value.
 */
export function getFieldcallConfig(): FieldcallConfig | null {
  const base = httpsOrigin("FIELDCALL_API_BASE");
  const mediaOrigin = httpsOrigin("FIELDCALL_MEDIA_ORIGIN");

  const key = (process.env.FIELDCALL_API_KEY ?? "").trim();
  const keyOk = KEY_RE.test(key);
  if (!keyOk) reject("FIELDCALL_API_KEY", "not a valid API key");

  const since = (process.env.FIELDCALL_IMPORT_SINCE ?? "").trim();
  const sinceOk = realDate(since);
  if (!sinceOk) reject("FIELDCALL_IMPORT_SINCE", "not a YYYY-MM-DD date");

  const inspectorRaw = (process.env.FIELDCALL_DEFAULT_INSPECTOR_ID ?? "").trim();
  let defaultInspectorId: string | null = null;
  if (inspectorRaw) {
    if (UUID_RE.test(inspectorRaw)) defaultInspectorId = inspectorRaw;
    else reject("FIELDCALL_DEFAULT_INSPECTOR_ID", "not a uuid");
  }

  if (!base || !mediaOrigin || !keyOk || !sinceOk) return null;
  return { base, key, mediaOrigin, importSince: since, defaultInspectorId };
}
