import { readFileSync } from "node:fs";
import path from "node:path";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { inspectionMedia, inspections } from "@/lib/db/schema";

describe("FieldCall columns in the Drizzle schema", () => {
  it("inspections has the three link columns", () => {
    const cols = getTableColumns(inspections);
    expect(cols.fcpJobId.name).toBe("fcp_job_id");
    expect(cols.fcpJobId.notNull).toBe(false);
    expect(cols.fcpJobNumber.name).toBe("fcp_job_number");
    expect(cols.fcpJobNumber.notNull).toBe(false);
    expect(cols.fcpImportIssues.name).toBe("fcp_import_issues");
    expect(cols.fcpImportIssues.notNull).toBe(true);
    expect(cols.fcpImportIssues.default).toEqual([]);
  });

  it("inspection_media has source_ref", () => {
    expect(getTableColumns(inspectionMedia).sourceRef.name).toBe("source_ref");
  });

  it("declares both unique indexes", () => {
    const a = getTableConfig(inspections).indexes.map((i) => i.config.name);
    const b = getTableConfig(inspectionMedia).indexes.map((i) => i.config.name);
    expect(a).toContain("uq_inspections_fcp_job_id");
    expect(b).toContain("uq_inspection_media_source_ref");
    expect(
      getTableConfig(inspections).indexes.find((i) => i.config.name === "uq_inspections_fcp_job_id")
        ?.config.unique,
    ).toBe(true);
  });
});

describe("migration 0017 file", () => {
  const text = readFileSync(
    path.join(process.cwd(), "src/lib/db/migrations/0017_fieldcall_import.sql"),
    "utf8",
  );

  it("has the section B marker exactly once", () => {
    expect(text.split("-- @@SECTION B: storage policies").length - 1).toBe(1);
  });

  it("never uses CONCURRENTLY (it runs inside a transaction)", () => {
    expect(text).not.toMatch(/CONCURRENTLY/i);
  });
});
