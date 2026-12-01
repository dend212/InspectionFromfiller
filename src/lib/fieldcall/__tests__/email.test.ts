import { describe, expect, it } from "vitest";
import { usableEmail } from "../email";
import { isOnJob } from "../inspector";
import { mapFieldcallJob } from "../map-job";
import { parseFieldcallList, parseFieldcallPayload } from "../schema";
import { FIXTURE_API_BASE, fullPayload, listJob, listResponse } from "./fixtures";

const NOW = "2026-12-12T09:00:00.000Z";

describe("usableEmail", () => {
  it("accepts a plain ASCII address, trimmed", () => {
    expect(usableEmail("  user@example.com ")).toBe("user@example.com");
  });
  it.each([
    "user@żabka.pl",
    "üser@example.com",
    "ｕｓｅｒ@example.com",
    "user@example.com\u0000",
    "not an email",
    "",
    "a@b",
  ])("refuses %j", (raw) => {
    expect(usableEmail(raw)).toBeNull();
  });
});

describe("the text cleaner never rewrites an email", () => {
  it("customer.email stays exactly as FieldCall sent it (never folded to ASCII)", () => {
    const raw = fullPayload();
    raw.customer.email = "user@żabka.pl";
    const r = parseFieldcallPayload(raw, FIXTURE_API_BASE);
    if (r.kind !== "full") throw new Error("expected full");
    expect(r.payload.customer.email).toBe("user@żabka.pl");
    expect(JSON.stringify(r)).not.toContain("user@zabka.pl");
  });
  it("a tech email that is not plain ASCII becomes unusable, never a folded address", () => {
    const raw = fullPayload();
    raw.techs[0].email = "tech@żabka.pl";
    const r = parseFieldcallPayload(raw, FIXTURE_API_BASE);
    if (r.kind !== "full") throw new Error("expected full");
    expect(r.payload.techs[0].email).toBe("");
    expect(JSON.stringify(r)).not.toContain("zabka");
  });
  it("a usable tech email is untouched (list and payload)", () => {
    const raw = fullPayload();
    raw.techs[0].email = "Tech@Example.com";
    const r = parseFieldcallPayload(raw, FIXTURE_API_BASE);
    if (r.kind !== "full") throw new Error("expected full");
    expect(r.payload.techs[0].email).toBe("Tech@Example.com");
    const list = parseFieldcallList(
      listResponse([listJob({ techs: [{ ...raw.techs[0], email: "tech@żabka.pl" }] })]),
    );
    expect(list.jobs[0].techs[0].email).toBe("");
  });
  it("a folded sign-in address does not match a tech's accented address", () => {
    expect(isOnJob("tech@zabka.pl", [{ email: "tech@żabka.pl" }])).toBe(false);
    const raw = fullPayload();
    raw.techs[0].email = "tech@żabka.pl";
    const r = parseFieldcallPayload(raw, FIXTURE_API_BASE);
    if (r.kind !== "full") throw new Error("expected full");
    expect(isOnJob("tech@zabka.pl", r.payload.techs)).toBe(false);
  });
});

describe("customer email in the mapper", () => {
  const run = (email: string | null, role: "admin" | "field_tech" = "admin") => {
    const p = fullPayload();
    p.customer.email = email;
    return mapFieldcallJob(
      { kind: "full", payload: p, jobUrl: null },
      { inspectorName: "X", importerRole: role, now: NOW },
    );
  };
  it("a good address is pre-filled", () => {
    expect(run("user@example.com").columns.customerEmail).toBe("user@example.com");
  });
  it("an accented address is left empty with a plain issue; the folded address is never produced", () => {
    const plan = run("user@żabka.pl");
    expect(plan.columns.customerEmail).toBeNull();
    expect(JSON.stringify(plan)).not.toContain("zabka");
    expect(plan.issues.map((i) => i.kind)).toContain("customer_email_unusable");
  });
  it("a malformed address is left empty with the same issue", () => {
    const plan = run("not an email");
    expect(plan.columns.customerEmail).toBeNull();
    expect(plan.issues.map((i) => i.kind)).toContain("customer_email_unusable");
  });
  it("no email, or a field tech, raises no issue", () => {
    expect(run(null).issues.map((i) => i.kind)).not.toContain("customer_email_unusable");
    expect(run("user@żabka.pl", "field_tech").issues.map((i) => i.kind)).not.toContain(
      "customer_email_unusable",
    );
  });
});
