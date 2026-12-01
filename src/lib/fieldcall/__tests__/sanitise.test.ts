import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { getDefaultFormValues } from "@/lib/validators/inspection";
import type { InspectionFormData } from "@/types/inspection";
import { clipCodePoints, sanitiseDeep, sanitiseImportedText } from "../sanitise";
import { parseFieldcallPayload } from "../schema";
import { fullPayload } from "./fixtures";

vi.mock("@/lib/pdf/load-public-file", () => ({
  loadPublicFile: vi.fn(async (relativePath: string) => {
    const buf = readFileSync(join(process.cwd(), "public", relativePath.replace(/^\//, "")));
    return new Uint8Array(buf);
  }),
}));
vi.mock("@/lib/pdf/photo-pages", () => ({
  buildPhotoPages: vi.fn(async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    return new Uint8Array(await doc.save());
  }),
}));

import { generateReport } from "@/lib/pdf/generate-report";

describe("sanitiseImportedText", () => {
  it("keeps plain ASCII and the accented letters WinAnsi has", () => {
    expect(sanitiseImportedText("Café Müller, Peña — “quoted” it’s 5 × 3 • ok…")).toBe(
      "Café Müller, Peña — “quoted” it’s 5 × 3 • ok…",
    );
  });

  it("drops the accent WinAnsi lacks: Nguyễn becomes Nguyen", () => {
    expect(sanitiseImportedText("Nguyễn")).toBe("Nguyen");
    expect(sanitiseImportedText("ễ")).toBe("e");
    expect(sanitiseImportedText("Łódź")).toBe("Lódz");
  });

  it("turns an arrow into ASCII and an emoji into a question mark", () => {
    expect(sanitiseImportedText("tank → drainfield")).toBe("tank -> drainfield");
    expect(sanitiseImportedText("all good 👍")).toBe("all good ?");
  });

  it("removes NUL and other control characters, keeping newline and tab only when multiline", () => {
    expect(sanitiseImportedText("a\u0000b\u0007c\u001bd\u007fe\u0085f")).toBe("abcdef");
    expect(sanitiseImportedText("a\nb\tc")).toBe("a b c");
    expect(sanitiseImportedText("a\nb\tc", { multiline: true })).toBe("a\nb\tc");
    expect(sanitiseImportedText("a\r\nb\rc", { multiline: true })).toBe("a\nb\nc");
  });

  it("removes zero-width and bidi format characters and maps odd spaces to a space", () => {
    expect(sanitiseImportedText("a​b‮c﻿d")).toBe("abcd");
    expect(sanitiseImportedText("a b　c")).toBe("a b c");
  });

  it("normalises to NFC (a decomposed é stays one é)", () => {
    expect(sanitiseImportedText("é")).toBe("é");
  });

  it("replaces a lone surrogate with a question mark", () => {
    expect(sanitiseImportedText("a\ud800b")).toBe("a?b");
  });

  it("cuts a 4,000-character note that ends in an emoji by code point", () => {
    const note = `${"a".repeat(3999)}😀`;
    const out = sanitiseImportedText(note, { multiline: true, maxCodePoints: 4000 });
    expect(Array.from(out)).toHaveLength(4000);
    expect(out.endsWith("?")).toBe(true);
    const longer = sanitiseImportedText(`${note}${"b".repeat(50)}`, { maxCodePoints: 4000 });
    expect(Array.from(longer)).toHaveLength(4000);
  });

  it("output is always encodable in WinAnsi (pdf-lib Helvetica) for a mixed bag of input", async () => {
    const nasty = "Nguyễn 👍→ “x” \u0000 ✓ ½ ǅ 日本語 ﬁ ‑ − ’   ſ";
    const out = sanitiseImportedText(nasty, { multiline: true });
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage();
    expect(() => {
      for (const line of out.split("\n")) {
        font.widthOfTextAtSize(line, 10);
        page.drawText(line, { font, size: 10 });
      }
    }).not.toThrow();
  });
});

describe("clipCodePoints", () => {
  it("never cuts through a surrogate pair", () => {
    expect(clipCodePoints("ab😀cd", 3)).toBe("ab😀");
    expect(clipCodePoints("ab😀cd", 2)).toBe("ab");
    expect(clipCodePoints("abc", 10)).toBe("abc");
  });
});

describe("sanitiseDeep", () => {
  it("cleans every string in nested data, except under the named keys", () => {
    const out = sanitiseDeep(
      { a: "Nguyễn\u0000", n: [{ b: "→" }], url: "https://x.example/ễ", count: 3 },
      { skipKeys: new Set(["url"]), multilineKeys: new Set() },
    );
    expect(out).toEqual({ a: "Nguyen", n: [{ b: "->" }], url: "https://x.example/ễ", count: 3 });
  });
});

describe("FieldCall responses are sanitised on the way in", () => {
  it("names, address, job number and answers are clean after parsing", () => {
    const raw = structuredClone(fullPayload()) as unknown as {
      customer: { name: string };
      job: { number: string };
      property: { line1: string };
      techs: Array<{ name: string }>;
      onSite: { answers: Record<string, { value?: string; valueLabel?: string }> };
    };
    raw.customer.name = "Nguyễn Văn\u0000 A";
    raw.job.number = "J\u000026-1";
    raw.property.line1 = "12 Main → Rd";
    raw.techs[0].name = "Zoë 👍";
    const key = Object.keys(raw.onSite.answers).find((k) => raw.onSite.answers[k].valueLabel);
    if (!key) throw new Error("fixture has no labelled answer");
    raw.onSite.answers[key].valueLabel = "Line1\r\nLine2 → ok 😀";
    const parsed = parseFieldcallPayload(raw, "https://fc.example");
    if (parsed.kind !== "full") throw new Error("expected full");
    expect(parsed.payload.customer.name).toBe("Nguyen Van A");
    expect(parsed.payload.job.number).toBe("J26-1");
    expect(parsed.payload.property.line1).toBe("12 Main -> Rd");
    expect(parsed.payload.techs[0].name).toBe("Zoë ?");
    expect(parsed.payload.onSite.answers[key]).toMatchObject({
      valueLabel: "Line1\nLine2 -> ok ?",
    });
  });
});

describe("the real PDF generation accepts sanitised imported text", () => {
  const dirty = {
    name: "Nguyễn Văn Ạ",
    note: `Tank → drainfield 👍 ok “fine”\u0000\n${"x".repeat(200)}`,
    address: "12 Main → Rd, Phở",
  };

  function formWith(clean: boolean): InspectionFormData {
    const f = (s: string, multiline = false) =>
      clean ? sanitiseImportedText(s, { multiline }) : s;
    const data = getDefaultFormValues("Daniel Endres") as unknown as InspectionFormData;
    data.facilityInfo.facilityName = f(dirty.name);
    data.facilityInfo.employeeName = f(dirty.name);
    data.facilityInfo.facilityAddress = f(dirty.address);
    data.septicTank.septicTankComments = f(dirty.note, true);
    data.disposalWorks.disposalWorksComments = f(dirty.note, true);
    return data;
  }

  it("control: the same text left unsanitised does make pdf-lib throw", async () => {
    await expect(generateReport(formWith(false), null)).rejects.toThrow();
  });

  it("with the text sanitised, generateReport produces the PDF", async () => {
    const bytes = await generateReport(formWith(true), null);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(7);
  });

  it("a sanitised photo caption can be measured and drawn with the Helvetica the photo pages use", async () => {
    const caption = sanitiseImportedText("Inlet baffle → cracked 👍 Nguyễn’s tank");
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const page = doc.addPage();
    expect(() => {
      font.widthOfTextAtSize(caption, 11);
      page.drawText(caption, { font, size: 11, maxWidth: 300 });
    }).not.toThrow();
    expect(() => font.widthOfTextAtSize("Nguyễn", 11)).toThrow();
  });
});
