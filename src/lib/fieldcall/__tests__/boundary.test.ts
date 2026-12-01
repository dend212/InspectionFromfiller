import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Second line of defence behind `import "server-only"`: no client component and nothing under
 * src/components may import the FieldCall server modules, the API key is read in one file, and
 * nothing is ever exposed to the browser through a NEXT_PUBLIC_ variable.
 */
const SRC = join(process.cwd(), "src");
const FIELDCALL_IMPORT =
  /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']*lib\/fieldcall(?:\/[^"']*)?)["']/g;
const USE_CLIENT = /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*["']use client["']/;
/** Pure, browser-safe modules a client component may use */
const BROWSER_SAFE = new Set(["dates", "labels", "import-source", "error-copy", "customer-email"]);
const SERVER_ONLY_REQUIRED = ["config", "client", "photos", "photo-retry", "job-url"];

function walk(dir: string, includeTests = false): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules") return [];
      if (name === "__tests__" && !includeTests) return [];
      return walk(path, includeTests);
    }
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const fieldcallImports = (text: string): string[] =>
  [...text.matchAll(FIELDCALL_IMPORT)].map((m) => m[1]);
const moduleName = (spec: string): string => spec.split("lib/fieldcall/")[1] ?? "";

describe("FieldCall client boundary", () => {
  it("the detectors work", () => {
    expect(fieldcallImports('import { x } from "@/lib/fieldcall/client";')).toEqual([
      "@/lib/fieldcall/client",
    ]);
    expect(fieldcallImports('import("../../lib/fieldcall/photos")')).toEqual([
      "../../lib/fieldcall/photos",
    ]);
    expect(fieldcallImports('import type { A } from "@/types/fieldcall-import";')).toEqual([]);
    expect(USE_CLIENT.test('"use client";\nimport x from "y";')).toBe(true);
    expect(USE_CLIENT.test('import x from "y";\n// "use client"')).toBe(false);
  });

  it('no "use client" file and nothing under src/components imports a server FieldCall module', () => {
    const offenders = walk(SRC).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      const inComponents = relative(SRC, file).split(sep)[0] === "components";
      if (!inComponents && !USE_CLIENT.test(text)) return [];
      return fieldcallImports(text)
        .filter((spec) => !BROWSER_SAFE.has(moduleName(spec)))
        .map((spec) => `${relative(SRC, file)} imports ${spec}`);
    });
    expect(offenders).toEqual([]);
  });

  it("the browser-safe modules import no server-only code themselves", () => {
    for (const name of BROWSER_SAFE) {
      const text = readFileSync(join(SRC, "lib/fieldcall", `${name}.ts`), "utf8");
      expect(text).not.toMatch(/server-only|process\.env|\bfetch\(/);
      for (const spec of fieldcallImports(text))
        expect(BROWSER_SAFE.has(moduleName(spec))).toBe(true);
      for (const m of text.matchAll(/from\s+["']\.\/([^"']+)["']/g)) {
        // a type-only import of the contract is erased at build time
        expect(["contract"]).toContain(m[1]);
      }
    }
  });

  it("the API key is named in exactly one non-test file", () => {
    const files = walk(SRC)
      .filter((file) => readFileSync(file, "utf8").includes("FIELDCALL_API_KEY"))
      .map((file) => relative(SRC, file));
    expect(files).toEqual([join("lib", "fieldcall", "config.ts")]);
  });

  it("no variable that would reach the browser is ever named for FieldCall", () => {
    const needle = ["NEXT_PUBLIC", "FIELDCALL"].join("_");
    const files = walk(SRC, true)
      .filter((file) => readFileSync(file, "utf8").includes(needle))
      .map((file) => relative(SRC, file));
    expect(files).toEqual([]);
  });

  it('every file that reads the settings or calls fetch starts with import "server-only"', () => {
    const dir = join(SRC, "lib", "fieldcall");
    const files = walk(dir).filter((f) => relative(dir, f).split(sep).length === 1);
    const needsGuard = new Set(SERVER_ONLY_REQUIRED);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (/process\.env|getFieldcallConfig|\bfetch\(|fetchImpl|createAdminClient/.test(text)) {
        needsGuard.add(relative(dir, file).replace(/\.ts$/, ""));
      }
    }
    const missing = [...needsGuard].filter(
      (name) => !/^import "server-only";/.test(readFileSync(join(dir, `${name}.ts`), "utf8")),
    );
    expect(missing).toEqual([]);
  });
});
