import { clipCodePoints } from "@/lib/import-text";

export { clipCodePoints };

/**
 * The one sanitiser for every string that comes from FieldCall, applied right after the response is
 * validated (schema.ts) and before anything is mapped or stored.
 *
 * Why: pdf-lib's built-in Helvetica only encodes WinAnsi (Windows-1252) and throws on anything else when
 * a field is filled or a caption is drawn, and Postgres text/jsonb reject NUL. What it does, in order:
 *  - NFC normalisation (a decomposed "é" becomes one "é", which WinAnsi has);
 *  - control characters removed (NUL, ESC, DEL, NEL ...); newline and tab kept only when `multiline`,
 *    otherwise they become a space; CRLF and CR become "\n"; zero-width / bidi format characters removed;
 *    other space separators become a plain space;
 *  - a character outside WinAnsi gets a close ASCII equivalent where one exists ("→" -> "->", "ễ" -> "e",
 *    "ﬁ" -> "fi"), otherwise "?" (emoji, CJK, lone surrogates);
 *  - optional cut to `maxCodePoints` by code point, never through a surrogate pair.
 * Curly quotes, dashes, "…", "•" and the accented letters WinAnsi has are left alone.
 * Not for text typed in the wizard: only FieldCall responses go through here.
 */

const WIN_ANSI_EXTRA = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152,
  0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a,
  0x0153, 0x017e, 0x0178,
]);

/** True for the code points pdf-lib's WinAnsi encoding can draw (printable only; no controls, no NBSP) */
export function isWinAnsiPrintable(cp: number): boolean {
  return (
    (cp >= 0x20 && cp <= 0x7e) ||
    (cp >= 0xa1 && cp <= 0xff && cp !== 0xad) ||
    WIN_ANSI_EXTRA.has(cp)
  );
}

const ASCII_FOR: Record<string, string> = {
  "→": "->",
  "←": "<-",
  "↔": "<->",
  "⇒": "=>",
  "⇐": "<=",
  "⇔": "<=>",
  "➔": "->",
  "➜": "->",
  "−": "-",
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "―": "-",
  "′": "'",
  "″": '"',
  "‛": "'",
  "‟": '"',
  "≤": "<=",
  "≥": ">=",
  "≠": "!=",
  "≈": "~",
  "✓": "v",
  "✔": "v",
  "✗": "x",
  "✘": "x",
  ł: "l",
  Ł: "L",
  đ: "d",
  Đ: "D",
  ı: "i",
  ſ: "s",
  ħ: "h",
  Ħ: "H",
  ŧ: "t",
  Ŧ: "T",
};

const MARKS = /\p{M}/gu;

function replacementFor(ch: string): string {
  const mapped = ASCII_FOR[ch];
  if (mapped !== undefined) return mapped;
  // NFKD splits accents off and expands ligatures ("ễ" -> "e" + marks, "ﬁ" -> "fi")
  const folded = ch.normalize("NFKD").replace(MARKS, "");
  if (folded && Array.from(folded).every((c) => isWinAnsiPrintable(c.codePointAt(0) ?? 0))) {
    return folded;
  }
  return "?";
}

export interface SanitiseOptions {
  /** Keep "\n" and "\t" (a multi-line form field). Otherwise they become a space. */
  multiline?: boolean;
  /** Cut to this many code points, never through a surrogate pair */
  maxCodePoints?: number;
}

export function sanitiseImportedText(raw: string, opts: SanitiseOptions = {}): string {
  const text = raw.normalize("NFC").replace(/\r\n?/g, "\n");
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === "\n" || ch === "\t") {
      out += opts.multiline ? ch : " ";
    } else if (cp === 0x2028 || cp === 0x2029) {
      out += opts.multiline ? "\n" : " ";
    } else if (/^[\p{Cc}\p{Cf}]$/u.test(ch)) {
      // controls (NUL, ESC, DEL, NEL ...) and zero-width / bidi format characters: dropped
    } else if (/^\p{Zs}$/u.test(ch)) {
      out += " ";
    } else if (isWinAnsiPrintable(cp)) {
      out += ch;
    } else {
      out += replacementFor(ch);
    }
  }
  return opts.maxCodePoints === undefined ? out : clipCodePoints(out, opts.maxCodePoints);
}

export interface DeepOptions {
  /** Keys whose string values are left exactly as they are (URLs) */
  skipKeys: ReadonlySet<string>;
  /** Keys whose string values may keep newlines and tabs (free text) */
  multilineKeys: ReadonlySet<string>;
}

/** Sanitises every string in parsed JSON-like data (arrays inherit their parent key). Pure: returns a copy. */
export function sanitiseDeep<T>(value: T, opts: DeepOptions, key = ""): T {
  if (typeof value === "string") {
    if (opts.skipKeys.has(key)) return value;
    return sanitiseImportedText(value, { multiline: opts.multilineKeys.has(key) }) as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => sanitiseDeep(v, opts, key)) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitiseDeep(v, opts, k);
    }
    return out as T;
  }
  return value;
}
