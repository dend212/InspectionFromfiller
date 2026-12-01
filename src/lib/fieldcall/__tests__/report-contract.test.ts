import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REPORT_CONTRACT_SHA256, REPORT_PDF_STORED_MAX_BYTES } from "../contract";
import { FCP_ERROR_CODES } from "../errors";
import { parseFieldcallReportPut, parseFieldcallReportStatus } from "../schema";

describe("FieldCall report contract", () => {
  it("pins the stage 1 contract byte for byte", () => {
    const hash = createHash("sha256")
      .update(readFileSync("docs/contracts/iff-report-v1.json"))
      .digest("hex");
    expect(hash).toBe(REPORT_CONTRACT_SHA256);
    const contract = JSON.parse(readFileSync("docs/contracts/iff-report-v1.json", "utf8"));
    expect(contract.limits.pdfStoredMaxBytes).toBe(REPORT_PDF_STORED_MAX_BYTES);
    expect(hash).toBe("e2db22481bc7b5e680b874d2304eb54ac573263e94e5a198566091051e6a5514");
  });
  it("accepts stage 1 response fixtures and rejects additional keys", () => {
    for (const [name, parse] of [
      ["report-get", parseFieldcallReportStatus],
      ["report-put", parseFieldcallReportPut],
    ] as const) {
      const fixture = JSON.parse(
        readFileSync(`src/lib/fieldcall/__tests__/fixtures/${name}.json`, "utf8"),
      );
      expect(() => parse(fixture)).not.toThrow();
      if (name === "report-get") expect(() => parse({ ...fixture, extra: true })).toThrow();
      else
        expect(() =>
          parse({ reportSentAt: fixture.reportSentAt, pdf: fixture.pdf, extra: true }),
        ).not.toThrow();
      const missing = { ...fixture };
      delete missing[name === "report-get" ? "payment" : "pdf"];
      expect(() => parse(missing)).toThrow();
      expect(() =>
        parse({ ...fixture, [name === "report-get" ? "payment" : "pdf"]: "invalid" }),
      ).toThrow();
    }
  });
  it("accepts the stage 1 error fixture codes", () => {
    for (const name of ["report-error-409", "report-error-422"]) {
      const fixture = JSON.parse(
        readFileSync(`src/lib/fieldcall/__tests__/fixtures/${name}.json`, "utf8"),
      );
      expect(FCP_ERROR_CODES).toContain(fixture.error);
    }
  });
  it("accepts the refreshed cancelled-job error fixture", () => {
    const error = JSON.parse(
      readFileSync("src/lib/fieldcall/__tests__/fixtures/report-error-409.json", "utf8"),
    );
    expect(error.error).toBe("job_cancelled");
    expect(FCP_ERROR_CODES).toContain(error.error);
  });
});
