// biome-ignore-all lint/suspicious/noExplicitAny: these tests mutate and inspect untyped JSON

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ZodObject } from "zod";
import { ADEQ_CONTRACT_PATH } from "../contract";
import { FCP_ERROR_CODES, FCP_READ_ERROR_CODES, FCP_REPORT_ERROR_CODES } from "../errors";
import {
  fcpAddressSchema,
  fcpAnsweredSchema,
  fcpInvalidSchema,
  fcpListJobSchema,
  fcpListSchema,
  fcpMissingPhotoSchema,
  fcpOkPhotoSchema,
  fcpOnSiteSchema,
  fcpPayloadSchema,
  fcpRejectedPhotoSchema,
  fcpReportPutResponseSchema,
  fcpReportStatusSchema,
  fcpTechSchema,
  fcpUnansweredSchema,
} from "../schema";

type Node = Record<string, any>;
const contract = JSON.parse(readFileSync(path.join(process.cwd(), ADEQ_CONTRACT_PATH), "utf8")) as {
  responses: { list: Node; payload: Node; error: Node };
};
const { list, payload, error } = contract.responses;

function expectParity(node: Node, schema: ZodObject, label: string) {
  const props = Object.keys(node.properties).sort();
  const required = [...node.required].sort();
  expect(props, `${label}: contract requires every property`).toEqual(required);
  expect(node.additionalProperties, `${label}: additionalProperties false`).toBe(false);
  expect(Object.keys(schema.shape).sort(), label).toEqual(props);
}

const answerVariants: Node[] =
  payload.properties.onSite.properties.answers.patternProperties["^adeq\\."].oneOf;
const variant = (status: string) =>
  answerVariants.find((v) => v.properties.status.const === status)!;
const photoVariants: Node[] = variant("answered").properties.photo.oneOf;
const photoVariant = (status: string) =>
  photoVariants.find((v) => v.properties?.status?.const === status)!;

describe("schema parity with the contract file", () => {
  it("list shapes", () => {
    expectParity(list, fcpListSchema, "list root");
    const job = list.properties.jobs.items;
    expectParity(job, fcpListJobSchema, "list job");
    expectParity(job.properties.serviceAddress, fcpAddressSchema, "serviceAddress");
    expectParity(job.properties.techs.items, fcpTechSchema, "list tech");
    expectParity(job.properties.onSite, fcpListJobSchema.shape.onSite, "list onSite");
    expectParity(job.properties.report, fcpListJobSchema.shape.report, "list report");
  });

  it("payload shapes", () => {
    expectParity(payload, fcpPayloadSchema, "payload root");
    const p = payload.properties;
    expectParity(p.job, fcpPayloadSchema.shape.job, "job");
    expectParity(
      p.job.properties.visits.items,
      fcpPayloadSchema.shape.job.shape.visits.element,
      "visit",
    );
    expectParity(p.customer, fcpPayloadSchema.shape.customer, "customer");
    expectParity(p.property, fcpPayloadSchema.shape.property, "property");
    expectParity(p.techs.items, fcpTechSchema, "payload tech");
    expectParity(p.report, fcpPayloadSchema.shape.report, "report");
    expectParity(p.onSite, fcpOnSiteSchema, "onSite");
    expectParity(
      p.onSite.properties.requiredMissing.items,
      fcpOnSiteSchema.shape.requiredMissing.element,
      "requiredMissing item",
    );
    expectParity(
      p.onSite.properties.legacyAnswers.items,
      fcpOnSiteSchema.shape.legacyAnswers.element,
      "legacyAnswers item",
    );
  });

  it("answer and photo variants", () => {
    expect(answerVariants).toHaveLength(3);
    expectParity(variant("answered"), fcpAnsweredSchema, "answered");
    expectParity(variant("unanswered"), fcpUnansweredSchema, "unanswered");
    expectParity(variant("invalid"), fcpInvalidSchema, "invalid");
    expect(photoVariants).toHaveLength(4);
    expect(photoVariants.some((v) => v.type === "null")).toBe(true);
    expectParity(photoVariant("ok"), fcpOkPhotoSchema, "ok photo");
    expectParity(photoVariant("rejected"), fcpRejectedPhotoSchema, "rejected photo");
    expectParity(photoVariant("missing"), fcpMissingPhotoSchema, "missing photo");
  });

  it("enums", () => {
    const sorted = (a: readonly string[]) => [...a].sort();
    const zodEnum = (s: any) => sorted(s.options as string[]);
    expect(sorted(list.properties.jobs.items.properties.onSite.properties.checklist.enum)).toEqual(
      zodEnum(fcpListJobSchema.shape.onSite.shape.checklist),
    );
    expect(sorted(list.properties.jobs.items.properties.report.properties.payment.enum)).toEqual(
      zodEnum(fcpListJobSchema.shape.report.shape.payment),
    );
    expect(sorted(payload.properties.onSite.properties.checklist.enum)).toEqual(
      zodEnum(fcpOnSiteSchema.shape.checklist),
    );
    expect(
      sorted(
        payload.properties.onSite.properties.requiredMissing.items.properties.reasons.items.enum,
      ),
    ).toEqual(zodEnum(fcpOnSiteSchema.shape.requiredMissing.element.shape.reasons.element));
    expect(sorted(variant("invalid").properties.reason.enum)).toEqual(
      zodEnum(fcpInvalidSchema.shape.reason),
    );
  });

  it("requiredMissing.key nullability equals the contract (plain string)", () => {
    const type = payload.properties.onSite.properties.requiredMissing.items.properties.key.type;
    const contractNullable = Array.isArray(type) && type.includes("null");
    const zodNullable =
      fcpOnSiteSchema.shape.requiredMissing.element.shape.key.safeParse(null).success;
    expect(zodNullable).toBe(contractNullable);
  });

  it("error code enum equals FCP_ERROR_CODES", () => {
    const report = JSON.parse(readFileSync("docs/contracts/iff-report-v1.json", "utf8"));
    const reportCodes = report.responses.error.properties.error.enum as string[];
    expect([...error.properties.error.enum].sort()).toEqual([...FCP_READ_ERROR_CODES].sort());
    expect([...reportCodes].sort()).toEqual([...FCP_REPORT_ERROR_CODES].sort());
    expect([...new Set([...error.properties.error.enum, ...reportCodes])].sort()).toEqual(
      [...FCP_ERROR_CODES].sort(),
    );
  });

  it("report response shapes and enums match the report contract", () => {
    const report = JSON.parse(readFileSync("docs/contracts/iff-report-v1.json", "utf8"));
    expectParity(report.responses.get, fcpReportStatusSchema, "report GET");
    expectParity(report.responses.put, fcpReportPutResponseSchema, "report PUT");
    expect([...report.responses.get.properties.payment.enum].sort()).toEqual(
      [...fcpReportStatusSchema.shape.payment.options].sort(),
    );
    expect([...report.responses.put.properties.pdf.enum].sort()).toEqual(
      [...fcpReportPutResponseSchema.shape.pdf.options].sort(),
    );
  });

  it("contract pins schemaVersion and contractVersion to 1", () => {
    expect(list.properties.schemaVersion.const).toBe(1);
    expect(payload.properties.schemaVersion.const).toBe(1);
    expect(payload.properties.contractVersion.const).toBe(1);
  });
});
