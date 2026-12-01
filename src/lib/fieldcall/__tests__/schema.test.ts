// biome-ignore-all lint/suspicious/noExplicitAny: these tests mutate and inspect untyped JSON

import { describe, expect, it } from "vitest";
import { ADEQ_KEYS } from "../contract";
import { FieldcallError } from "../errors";
import {
  fcpListSchema,
  fcpPayloadSchema,
  parseFieldcallList,
  parseFieldcallPayload,
  sameOriginUrl,
} from "../schema";
import {
  answered,
  FIXTURE_API_BASE,
  fullPayload,
  ITEM_IDS,
  listJob,
  listResponse,
  MEDIA_INLET,
  okPhoto,
} from "./fixtures";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof FieldcallError ? e.code : "other";
  }
  return undefined;
};

describe("fixtures", () => {
  it("parse (list and payload)", () => {
    expect(fcpListSchema.safeParse(listResponse()).success).toBe(true);
    expect(fcpPayloadSchema.safeParse(fullPayload()).success).toBe(true);
    const r = parseFieldcallPayload(fullPayload(), FIXTURE_API_BASE);
    expect(r.kind).toBe("full");
    expect(parseFieldcallList(listResponse()).jobs).toHaveLength(1);
  });
});

describe("strictness", () => {
  it("rejects an unknown key at every level", () => {
    const cases: Array<(p: Record<string, any>) => void> = [
      (p) => {
        p.extra = 1;
      },
      (p) => {
        p.job.extra = 1;
      },
      (p) => {
        p.property.extra = 1;
      },
      (p) => {
        p.onSite.answers[ADEQ_KEYS.pumped].extra = 1;
      },
      (p) => {
        p.onSite.answers[ADEQ_KEYS.inletBaffle].photo.extra = 1;
      },
    ];
    for (const mutate of cases) {
      const p = clone(fullPayload()) as Record<string, any>;
      mutate(p);
      expect(codeOf(() => parseFieldcallPayload(p, FIXTURE_API_BASE))).toBe("bad_response");
    }
    const list = clone(listResponse()) as Record<string, any>;
    list.jobs[0].onSite.extra = true;
    expect(codeOf(() => parseFieldcallList(list))).toBe("bad_response");
  });

  it("rejects an answers key that is not adeq.* or breaks FIELD_KEY_RE", () => {
    for (const bad of ["foo.bar", "adeq", "adeq.Tank.x"]) {
      const p = clone(fullPayload()) as Record<string, any>;
      p.onSite.answers[bad] = answered(ADEQ_KEYS.pumped, "yes", "Yes");
      expect(codeOf(() => parseFieldcallPayload(p, FIXTURE_API_BASE))).toBe("bad_response");
    }
  });

  it("rejects a non-uuid itemId, mediaId and jobId", () => {
    const a = clone(fullPayload()) as Record<string, any>;
    a.onSite.answers[ADEQ_KEYS.pumped].itemId = "not-a-uuid";
    const b = clone(fullPayload()) as Record<string, any>;
    b.onSite.answers[ADEQ_KEYS.inletBaffle].photo = okPhoto("nope");
    const c = clone(fullPayload()) as Record<string, any>;
    c.job.id = "123";
    for (const p of [a, b, c]) {
      expect(codeOf(() => parseFieldcallPayload(p, FIXTURE_API_BASE))).toBe("bad_response");
    }
    const list = clone(listResponse()) as Record<string, any>;
    list.jobs[0].jobId = "x";
    expect(codeOf(() => parseFieldcallList(list))).toBe("bad_response");
  });

  it("accepts the three answer variants and the three photo variants", () => {
    const p = clone(fullPayload()) as Record<string, any>;
    p.onSite.answers[ADEQ_KEYS.pumped] = {
      itemId: ITEM_IDS[ADEQ_KEYS.pumped],
      status: "unanswered",
      photo: null,
    };
    p.onSite.answers[ADEQ_KEYS.sizeGallons] = {
      itemId: ITEM_IDS[ADEQ_KEYS.sizeGallons],
      status: "invalid",
      reason: "out_of_range",
      photo: { status: "rejected" },
    };
    p.onSite.answers[ADEQ_KEYS.outletBaffle].photo = { status: "missing" };
    expect(parseFieldcallPayload(p, FIXTURE_API_BASE).kind).toBe("full");
  });
});

describe("versions", () => {
  it("schemaVersion 2 → contract_mismatch (payload and list)", () => {
    const p = { ...fullPayload(), schemaVersion: 2 };
    expect(codeOf(() => parseFieldcallPayload(p, FIXTURE_API_BASE))).toBe("contract_mismatch");
    expect(codeOf(() => parseFieldcallList({ ...listResponse(), schemaVersion: 2 }))).toBe(
      "contract_mismatch",
    );
  });

  it("contractVersion 2 with an unreadable onSite → header_only with the header parsed", () => {
    const p = { ...fullPayload(), contractVersion: 2, onSite: { something: "new" } };
    const r = parseFieldcallPayload(p, FIXTURE_API_BASE);
    expect(r.kind).toBe("header_only");
    if (r.kind === "header_only") {
      expect(r.contractVersion).toBe(2);
      expect(r.header.property.line1).toBe("4821 E Cactus Rd");
      expect(r.jobUrl).toContain("/jobs/");
    }
  });

  it("contractVersion 1 with a bad onSite → bad_response (not header_only)", () => {
    const p = { ...fullPayload(), onSite: { checklist: "adeq_onsite" } };
    expect(codeOf(() => parseFieldcallPayload(p, FIXTURE_API_BASE))).toBe("bad_response");
  });

  it("a missing contractVersion or a non-object body → bad_response", () => {
    const { contractVersion: _c, ...rest } = fullPayload();
    expect(codeOf(() => parseFieldcallPayload(rest, FIXTURE_API_BASE))).toBe("bad_response");
    expect(codeOf(() => parseFieldcallPayload("x", FIXTURE_API_BASE))).toBe("bad_response");
    expect(codeOf(() => parseFieldcallList(null))).toBe("bad_response");
  });

  it("the error carries only a count of issues", () => {
    try {
      parseFieldcallPayload({ ...fullPayload(), onSite: {} }, FIXTURE_API_BASE);
    } catch (e) {
      expect((e as FieldcallError).issueCount).toBeGreaterThan(0);
      expect((e as FieldcallError).message).not.toContain("Pat");
    }
  });
});

describe("sameOriginUrl", () => {
  it("keeps the same https origin and drops everything else", () => {
    expect(sameOriginUrl("https://fcp.example.test/jobs/x", FIXTURE_API_BASE)).toBe(
      "https://fcp.example.test/jobs/x",
    );
    expect(sameOriginUrl("https://evil.example/jobs/x", FIXTURE_API_BASE)).toBeNull();
    expect(sameOriginUrl("http://fcp.example.test/jobs/x", FIXTURE_API_BASE)).toBeNull();
    expect(sameOriginUrl("https://u:p@fcp.example.test/jobs/x", FIXTURE_API_BASE)).toBeNull();
    expect(sameOriginUrl("javascript:alert(1)", FIXTURE_API_BASE)).toBeNull();
    expect(sameOriginUrl("garbage", FIXTURE_API_BASE)).toBeNull();
  });
});

describe("nullable fields", () => {
  it("accept null everywhere the contract says so", () => {
    const list = listResponse([
      listJob({
        jobNumber: null,
        inspectionDate: null,
        customerName: null,
        report: { balanceCents: null },
        serviceAddress: {
          line1: null,
          line2: null,
          city: null,
          state: null,
          zip: null,
          useParcel: null,
          apn: null,
        },
      }),
    ]);
    expect(fcpListSchema.safeParse(list).success).toBe(true);

    const p = clone(
      fullPayload({
        job: { number: null, inspectionDate: null },
        customer: { name: null, email: null },
        property: {
          line1: null,
          line2: null,
          city: null,
          state: null,
          zip: null,
          useParcel: null,
          apn: null,
          tankCount: null,
        },
        report: { balanceCents: null, sentAt: null },
      }),
    ) as Record<string, any>;
    p.onSite.answers[ADEQ_KEYS.pumped].answeredAt = null;
    p.onSite.answers[ADEQ_KEYS.pumped].answeredBy = null;
    p.onSite.answers[ADEQ_KEYS.inletBaffle].photo = okPhoto(MEDIA_INLET, { sizeBytes: null });
    expect(fcpPayloadSchema.safeParse(p).success).toBe(true);
  });

  it("requiredMissing.key is a plain string: null is refused (per the contract file)", () => {
    const p = clone(fullPayload()) as Record<string, any>;
    p.onSite.requiredMissing = [{ key: null, label: "x", reasons: ["photo"] }];
    expect(codeOf(() => parseFieldcallPayload(p, FIXTURE_API_BASE))).toBe("bad_response");
    p.onSite.requiredMissing = [{ key: ADEQ_KEYS.pumped, label: "x", reasons: ["photo"] }];
    expect(parseFieldcallPayload(p, FIXTURE_API_BASE).kind).toBe("full");
  });
});
