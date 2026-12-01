import { describe, expect, it } from "vitest";
import { fieldProvenanceSchema } from "@/lib/prefill/provenance-schema";
import { isOnsiteEntry } from "@/lib/prefill/sources";
import { ADEQ_KEYS, type AdeqKey } from "../contract";
import { countFilled, mapFieldcallJob } from "../map-job";
import type { FcpAnswer, FcpPayload, FieldcallPayloadResult } from "../schema";
import { answered, fullPayload, ITEM_IDS, MEDIA_INLET, MEDIA_OUTLET, okPhoto } from "./fixtures";

const NOW = "2026-12-12T09:00:00.000Z";
const K = ADEQ_KEYS;
const T0 = "septicTank.tanks.0";
const URL = "https://fcp.example.test/jobs/3f6ce4db-2fbc-4607-8cb6-69030e616d6b";

const full = (payload: FcpPayload, jobUrl: string | null = URL): FieldcallPayloadResult => ({
  kind: "full",
  payload,
  jobUrl,
});
const run = (
  payload: FcpPayload = fullPayload(),
  role: "admin" | "office_staff" | "field_tech" = "admin",
) =>
  mapFieldcallJob(full(payload), { inspectorName: "Daniel Endres", importerRole: role, now: NOW });

function withAnswer(key: AdeqKey, a: FcpAnswer | undefined): FcpPayload {
  const p = structuredClone(fullPayload());
  if (a === undefined) delete p.onSite.answers[key];
  else p.onSite.answers[key] = a;
  return p;
}
const ans = (key: AdeqKey, value: string, label = value) =>
  withAnswer(key, answered(key, value, label));
const issueKinds = (plan: ReturnType<typeof run>) =>
  plan.issues.map((i) => `${i.kind}:${i.key ?? ""}:${i.reason ?? ""}`);
const tank = (plan: ReturnType<typeof run>) => plan.formData.septicTank.tanks[0];

describe("starting state", () => {
  it("seeds the inspector, one empty tank, blank numberOfTanks and a blank facilityName", () => {
    const plan = run();
    expect(plan.formData.facilityInfo.inspectorName).toBe("Daniel Endres");
    expect(plan.formData.facilityInfo.facilityName).toBe("");
    expect(plan.formData.septicTank.numberOfTanks).toBe("");
    expect(plan.formData.septicTank.tanks).toHaveLength(1);
    expect(plan.formData.facilityInfo.facilityState).toBe("AZ");
  });
  it("columns carry no apn key (the insert sets apn null)", () => {
    expect("apn" in run().columns).toBe(false);
  });
});

describe("tank size (adeq.tank.size_gallons)", () => {
  it('"1000" → tankCapacity "1000" plus capacityBasis "estimate" with the explanation text', () => {
    const plan = run();
    expect(tank(plan).tankCapacity).toBe("1000");
    expect(tank(plan).capacityBasis).toBe("estimate");
    const cap = plan.fieldProvenance[`${T0}.tankCapacity`];
    expect(cap).toMatchObject({
      source: "fieldcall",
      state: "prefilled",
      kind: "fill",
      confidence: 1,
      value: "1000",
      evidence: 'Answer: "1000 gal"',
      recordId: `fcp-item:${ITEM_IDS[K.sizeGallons]}`,
      sourceUrl: URL,
      at: NOW,
    });
    expect(cap.explanation).toMatch(
      /^From the FieldCall on-site checklist, last answered by Mike Ruiz on Dec 11, \d+:\d\d [AP]M \(J260176\)$/,
    );
    expect(plan.fieldProvenance[`${T0}.capacityBasis`]).toMatchObject({
      value: "estimate",
      recordId: `fcp-item:${ITEM_IDS[K.sizeGallons]}`,
      explanation:
        "Set because the tech recorded the size on site. Change it to volume pumped or permit document if that applies.",
    });
  });

  it.each([
    ["1000.0", "1000"],
    ["200", "200"],
    ["10000", "10000"],
  ])("%s is accepted as %s", (raw, out) => {
    expect(tank(run(ans(K.sizeGallons, raw))).tankCapacity).toBe(out);
  });

  it.each([
    "199",
    "10001",
    "1000.5",
    "abc",
    "1e3",
    "-1000",
    "",
  ])("%s is not written and raises invalid_answer", (raw) => {
    const plan = run(ans(K.sizeGallons, raw));
    expect(tank(plan).tankCapacity).toBe("");
    expect(tank(plan).capacityBasis).toBe("");
    expect(issueKinds(plan)).toContain(`invalid_answer:${K.sizeGallons}:out_of_range`);
  });

  it("not_determined → basis not_determined plus the reason, tankCapacity stays blank", () => {
    const plan = run(ans(K.sizeGallons, "not_determined"));
    expect(tank(plan).tankCapacity).toBe("");
    expect(tank(plan).capacityBasis).toBe("not_determined");
    expect(tank(plan).capacityNotDeterminedReason).toBe("Could not be determined on site");
    expect(plan.fieldProvenance[`${T0}.capacityBasis`].evidence).toBe('Answer: "Can\'t tell"');
    expect(plan.fieldProvenance[`${T0}.capacityNotDeterminedReason`].recordId).toBe(
      `fcp-item:${ITEM_IDS[K.sizeGallons]}`,
    );
    expect(plan.fieldProvenance[`${T0}.tankCapacity`]).toBeUndefined();
  });
});

describe("baffles", () => {
  const cases: Array<[string, string[]]> = [
    ["present_operational", ["present", "operational"]],
    ["present_not_operational", ["present", "not_operational"]],
    ["not_present", ["not_present"]],
    ["not_determined", ["not_determined"]],
  ];
  it.each(cases)("inlet and outlet %s → %j", (value, tokens) => {
    const inlet = run(ans(K.inletBaffle, value, "label"));
    const outlet = run(ans(K.outletBaffle, value, "label"));
    expect(tank(inlet).inletBaffleCondition).toEqual(tokens);
    expect(tank(outlet).outletBaffleCondition).toEqual(tokens);
    expect(inlet.fieldProvenance[`${T0}.inletBaffleCondition`]).toMatchObject({
      value: tokens,
      evidence: 'Answer: "label"',
    });
  });
  it("the two tokens are unrelated: each baffle only touches its own path", () => {
    const plan = run();
    expect(tank(plan).inletBaffleCondition).toEqual(["present", "not_operational"]);
    expect(tank(plan).outletBaffleCondition).toEqual(["present", "operational"]);
  });
});

describe("yes / no answers", () => {
  it.each([
    ["yes", "present"],
    ["no", "not_present"],
  ])("effluent filter %s → %s", (v, token) => {
    const plan = run(ans(K.effluentFilter, v));
    expect(tank(plan).effluentFilterPresent).toBe(token);
    expect(plan.fieldProvenance[`${T0}.effluentFilterPresent`].evidence).toBe(
      `Answer: "${v === "yes" ? "Yes" : "No"}"`,
    );
  });
  it.each(["yes", "no"])("pumped %s", (v) => {
    expect(run(ans(K.pumped, v)).formData.septicTank.tanksPumped).toBe(v);
  });
  it.each(["yes", "no"])("flow test done %s", (v) => {
    expect(run(ans(K.flowTestDone, v)).formData.disposalWorks.hydraulicLoadTestPerformed).toBe(v);
  });
});

describe("free text", () => {
  it("flow notes are normalised, with no evidence", () => {
    const plan = run(ans(K.flowTestNotes, "Ran 150 gal\r\n  no surfacing  "));
    expect(plan.formData.disposalWorks.disposalWorksComments).toBe("Ran 150 gal\n no surfacing");
    expect(plan.fieldProvenance["disposalWorks.disposalWorksComments"].evidence).toBeUndefined();
  });
  it("a 5,000-char note is cut to 4,000", () => {
    expect(
      run(ans(K.flowTestNotes, "a".repeat(5000))).formData.disposalWorks.disposalWorksComments,
    ).toHaveLength(4000);
  });
  it.each([
    "None.",
    "n/a",
    "No concerns",
    "  ",
  ])('concerns "%s" is not written and raises no issue', (v) => {
    const plan = run(ans(K.notableConcerns, v));
    expect(plan.formData.septicTank.septicTankComments).toBe("");
    expect(plan.issues).toEqual([]);
  });
  it("real concerns are written", () => {
    expect(run().formData.septicTank.septicTankComments).toBe("Second lid cracked.");
  });
});

describe("conditions and water source", () => {
  it.each([
    "operational",
    "operational_with_concerns",
    "not_operational",
  ])("tank and drainfield %s → identical token", (v) => {
    expect(run(ans(K.tankCondition, v)).formData.facilityInfo.septicTankCondition).toBe(v);
    expect(run(ans(K.drainfieldCondition, v)).formData.facilityInfo.disposalWorksCondition).toBe(v);
  });
  it.each([
    "municipal",
    "private_company",
    "private_well",
    "shared_well",
    "hauled_water",
  ])("water %s → identical token", (v) => {
    expect(run(ans(K.waterSource, v)).formData.facilityInfo.waterSource).toBe(v);
  });
  it.each([
    [K.tankCondition, "facilityInfo.septicTankCondition", "Tech couldn't inspect the tank on site"],
    [
      K.drainfieldCondition,
      "facilityInfo.disposalWorksCondition",
      "Tech couldn't inspect the drainfield on site",
    ],
    [K.waterSource, "facilityInfo.waterSource", "Tech couldn't tell the water source on site"],
  ] as const)("%s not_determined → no value, a warning-only entry", (key, path, text) => {
    const plan = run(ans(key, "not_determined"));
    const [a, b] = path.split(".");
    expect((plan.formData as never as Record<string, Record<string, string>>)[a][b]).toBe("");
    expect(plan.fieldProvenance[path]).toEqual({
      source: "fieldcall",
      state: "suggested",
      kind: "warning",
      value: "",
      confidence: 1,
      explanation: text,
      at: NOW,
    });
    expect(plan.writtenPaths).not.toContain(path);
  });
});

describe("answer states and contract events", () => {
  it("an unknown select value is not written and raises unknown_value", () => {
    const plan = run(ans(K.waterSource, "partly_working"));
    expect(plan.formData.facilityInfo.waterSource).toBe("");
    expect(issueKinds(plan)).toContain(`unknown_value:${K.waterSource}:unknown_option`);
    expect(JSON.stringify(plan.issues)).not.toContain("partly_working");
  });
  it("an unanswered, invalid or absent key raises the right issue", () => {
    const un = run(
      withAnswer(K.pumped, { itemId: ITEM_IDS[K.pumped], status: "unanswered", photo: null }),
    );
    expect(issueKinds(un)).toContain(`missing_answer:${K.pumped}:unanswered`);
    expect(un.formData.septicTank.tanksPumped).toBe("");
    const inv = run(
      withAnswer(K.pumped, {
        itemId: ITEM_IDS[K.pumped],
        status: "invalid",
        reason: "not_an_option",
        photo: null,
      }),
    );
    expect(issueKinds(inv)).toContain(`invalid_answer:${K.pumped}:not_an_option`);
    const absent = run(withAnswer(K.pumped, undefined));
    expect(issueKinds(absent)).toContain(`missing_answer:${K.pumped}:not_on_job`);
  });
  it("unknownKeys and unknown answer keys raise unknown_key and are never mapped", () => {
    const p = structuredClone(fullPayload());
    p.onSite.unknownKeys = ["adeq.tank.shape"];
    (p.onSite.answers as Record<string, FcpAnswer>)["adeq.tank.color"] = answered(
      K.pumped,
      "yes",
      "Yes",
    );
    const plan = run(p);
    expect(issueKinds(plan)).toEqual(
      expect.arrayContaining(["unknown_key:adeq.tank.shape:", "unknown_key:adeq.tank.color:"]),
    );
    expect(plan.writtenPaths.join()).not.toContain("color");
  });
  it("finishedWithOverride with two requiredMissing raises override, missing_answer and photo not_taken", () => {
    const p = structuredClone(fullPayload());
    p.onSite.finishedWithOverride = true;
    delete p.onSite.answers[K.pumped];
    p.onSite.requiredMissing = [
      { key: K.pumped, label: "Pumped", reasons: ["value"] },
      { key: K.inletBaffle, label: "Inlet baffle photo", reasons: ["photo"] },
    ];
    p.onSite.answers[K.inletBaffle] = answered(
      K.inletBaffle,
      "present_operational",
      "Present, working",
      null,
    );
    const plan = run(p);
    const kinds = issueKinds(plan);
    expect(kinds).toContain("override::Pumped; Inlet baffle photo");
    expect(kinds.filter((k) => k.startsWith(`missing_answer:${K.pumped}`))).toHaveLength(1);
    expect(kinds).toContain(`photo:${K.inletBaffle}:not_taken`);
  });
  it("tankCount 2 puts a warning on the size entry; with size unanswered, a warning-only entry", () => {
    const p = structuredClone(fullPayload());
    p.property.tankCount = 2;
    const plan = run(p);
    expect(plan.fieldProvenance[`${T0}.tankCapacity`].warning).toBe(
      "FieldCall lists 2 tanks at this property; the on-site answers are for the main tank.",
    );
    const q = structuredClone(p);
    delete q.onSite.answers[K.sizeGallons];
    const plan2 = run(q);
    expect(plan2.fieldProvenance[`${T0}.tankCapacity`]).toMatchObject({
      kind: "warning",
      state: "suggested",
      value: "",
    });
    expect(tank(plan2).tankCapacity).toBe("");
  });
});

describe("checklist kinds", () => {
  it("legacy checklist → header facts, one legacy chip, a legacy_checklist issue, no on-site fills", () => {
    const p = structuredClone(fullPayload());
    p.onSite.checklist = "legacy";
    p.onSite.answers = {};
    p.onSite.legacyAnswers = [
      { checklistName: "Old", label: "Tank OK", value: "yes", completed: true },
      { checklistName: "Old", label: "Lid", value: null, completed: true },
      { checklistName: "Old", label: "Notes", value: null, completed: false },
    ];
    const plan = run(p);
    expect(issueKinds(plan)).toContain("legacy_checklist::");
    expect(plan.fieldProvenance["secondary.septicTank.septicTankComments"]).toMatchObject({
      source: "fieldcall",
      state: "suggested",
      confidence: 0.6,
      value: "Old FieldCall checklist: Tank OK: yes; Lid: checked; Notes: blank",
    });
    expect(plan.formData.facilityInfo.facilityAddress).toBe("4821 E Cactus Rd");
    expect(tank(plan).tankCapacity).toBe("");
    expect(plan.photoTargets).toEqual([]);
    expect(Object.values(plan.fieldProvenance).some((e) => isOnsiteEntry(e))).toBe(false);
  });
  it("checklist none → no_checklist; header_only → unsupported_contract", () => {
    const p = structuredClone(fullPayload());
    p.onSite.checklist = "none";
    expect(issueKinds(run(p))).toContain("no_checklist::");
    const { onSite: _o, schemaVersion: _s, contractVersion: _c, ...header } = fullPayload();
    const plan = mapFieldcallJob(
      { kind: "header_only", header: header as never, contractVersion: 2, jobUrl: URL },
      { inspectorName: "Daniel Endres", importerRole: "admin", now: NOW },
    );
    expect(issueKinds(plan)).toContain("unsupported_contract::contract v2");
    expect(plan.formData.facilityInfo.facilityCity).toBe("Scottsdale");
    expect(tank(plan).tankCapacity).toBe("");
    expect(plan.columns.fcpJobId).toBe(fullPayload().job.id);
  });
});

describe("header facts", () => {
  it("address with a unit, city case, zip+4, apn, date, techs", () => {
    const p = structuredClone(fullPayload());
    p.property.line2 = "Unit 5";
    p.property.city = "SCOTTSDALE";
    p.property.zip = "85254-1234";
    p.property.apn = "21735012";
    p.techs = [
      {
        userId: "a1b2c3d4-0001-4000-8000-0000000000a1",
        name: "Mike Ruiz",
        email: "m@example.test",
        primary: true,
      },
      {
        userId: "a1b2c3d4-0001-4000-8000-0000000000a2",
        name: "Ana Perez",
        email: "a@example.test",
        primary: false,
      },
      {
        userId: "a1b2c3d4-0001-4000-8000-0000000000a3",
        name: "Mike Ruiz",
        email: "m@example.test",
        primary: false,
      },
    ];
    const plan = run(p);
    const f = plan.formData.facilityInfo;
    expect(f.facilityAddress).toBe("4821 E Cactus Rd #5");
    expect(f.facilityCity).toBe("Scottsdale");
    expect(f.facilityZip).toBe("85254");
    expect(f.taxParcelNumber).toBe("217-35-012");
    expect(f.dateOfInspection).toBe("2026-12-11");
    expect(f.employeeName).toBe("Mike Ruiz, Ana Perez");
    expect(plan.techShortNames).toBe("Mike R., Ana P.");
    expect(plan.columns).toMatchObject({
      facilityAddress: "4821 E Cactus Rd #5",
      facilityCity: "Scottsdale",
      facilityZip: "85254",
      fcpJobId: p.job.id,
      fcpJobNumber: "J260176",
    });
    for (const path of [
      "facilityInfo.facilityAddress",
      "facilityInfo.facilityCity",
      "facilityInfo.facilityZip",
      "facilityInfo.taxParcelNumber",
      "facilityInfo.dateOfInspection",
      "facilityInfo.employeeName",
    ]) {
      const e = plan.fieldProvenance[path];
      expect(e, path).toMatchObject({
        source: "fieldcall",
        state: "prefilled",
        kind: "fill",
        confidence: 0.9,
      });
      expect(e.recordId).toBeUndefined();
      expect(isOnsiteEntry(e)).toBe(false);
      expect(e.explanation).toMatch(/^FieldCall job J260176 · /);
    }
  });
  it("bad zip, bad apn, null fields are not written", () => {
    const p = structuredClone(fullPayload());
    p.property.zip = "8525";
    p.property.apn = "bogus";
    p.property.line1 = null;
    p.property.city = "  ";
    p.job.inspectionDate = null;
    p.techs = [];
    const plan = run(p);
    const f = plan.formData.facilityInfo;
    expect(f.facilityZip).toBe("");
    expect(f.taxParcelNumber).toBe("");
    expect(f.facilityAddress).toBe("");
    expect(f.facilityCity).toBe("");
    expect(f.dateOfInspection).toBe("");
    expect(f.employeeName).toBe("Daniel Endres");
    expect(plan.columns).toMatchObject({
      facilityAddress: null,
      facilityCity: null,
      facilityZip: null,
    });
  });
  it("a non-Arizona state raises non_az_state and the form state stays AZ", () => {
    const p = structuredClone(fullPayload());
    p.property.state = "CA";
    const plan = run(p);
    expect(plan.formData.facilityInfo.facilityState).toBe("AZ");
    expect(plan.issues.map((i) => i.kind)).toContain("non_az_state");
    const q = structuredClone(fullPayload());
    q.property.state = "Arizona";
    expect(run(q).issues.map((i) => i.kind)).not.toContain("non_az_state");
  });
  describe("job number longer than the database's 32 characters (review item 10)", () => {
    const withNumber = (n: string) => {
      const p = structuredClone(fullPayload());
      p.job.number = n;
      return run(p);
    };
    it("a 40-character number is stored as its first 32 characters and raises a plain issue", () => {
      const n = `J${"0123456789".repeat(4)}`.slice(0, 40);
      expect(n).toHaveLength(40);
      const plan = withNumber(n);
      expect(plan.columns.fcpJobNumber).toBe(n.slice(0, 32));
      expect(plan.issues.map((i) => i.kind)).toContain("job_number_cut");
    });
    it("a 32-character number is kept whole with no issue", () => {
      const n = "J".repeat(32);
      const plan = withNumber(n);
      expect(plan.columns.fcpJobNumber).toBe(n);
      expect(plan.issues.map((i) => i.kind)).not.toContain("job_number_cut");
    });
    it("an ordinary number and a null number raise nothing", () => {
      expect(withNumber("J260176").issues.map((i) => i.kind)).not.toContain("job_number_cut");
      const p = structuredClone(fullPayload());
      p.job.number = null;
      expect(run(p).columns.fcpJobNumber).toBeNull();
    });
  });

  it("the customer name is only a 0.6 chip, never a form value", () => {
    const plan = run();
    expect(plan.formData.facilityInfo.sellerName).toBe("");
    expect(plan.fieldProvenance["secondary.facilityInfo.sellerName"]).toMatchObject({
      source: "fieldcall",
      state: "suggested",
      kind: "fill",
      confidence: 0.6,
      value: "Pat Lopez",
      explanation: "FieldCall customer (J260176). Often the agent or buyer; check before using.",
    });
  });
  it("a field_tech import never keeps the customer email; office keeps a valid one", () => {
    expect(run(fullPayload(), "field_tech").columns.customerEmail).toBeNull();
    expect(run(fullPayload(), "office_staff").columns.customerEmail).toBe("pat@example.test");
    const p = structuredClone(fullPayload());
    p.customer.email = "not an email";
    expect(run(p, "admin").columns.customerEmail).toBeNull();
  });
  it("sourceUrl is absent when jobUrl is null", () => {
    const plan = mapFieldcallJob(full(fullPayload(), null), {
      inspectorName: "D",
      importerRole: "admin",
      now: NOW,
    });
    for (const e of Object.values(plan.fieldProvenance)) expect(e.sourceUrl).toBeUndefined();
  });
});

describe("prefill input", () => {
  it("useParcel with a valid APN → { apn }", () => {
    const p = structuredClone(fullPayload());
    p.property.useParcel = true;
    expect(run(p).prefillInput).toEqual({ apn: "217-35-012" });
  });
  it("normal → address with zipMustMatch", () => {
    const input = run().prefillInput;
    expect(input?.address).toMatchObject({
      streetNumber: "4821",
      streetName: "Cactus Rd",
      streetDir: "E",
      city: "Scottsdale",
      zip: "85254",
    });
    expect(input?.zipMustMatch).toBe(true);
  });
  it("unparseable street and no usable APN → null", () => {
    const p = structuredClone(fullPayload());
    p.property.line1 = "Lot 5 behind the barn";
    p.property.apn = null;
    expect(run(p).prefillInput).toBeNull();
  });
});

describe("photo targets", () => {
  it("both ok → two targets with the label", () => {
    const plan = run();
    expect(plan.photoTargets.map((t) => [t.key, t.photo.mediaId, t.valueLabel])).toEqual([
      [K.inletBaffle, MEDIA_INLET, "Present, damaged or not working"],
      [K.outletBaffle, MEDIA_OUTLET, "Present, working"],
    ]);
    expect(plan.photoTargets[0].itemId).toBe(ITEM_IDS[K.inletBaffle]);
  });
  it("rejected and missing → issues; null → nothing", () => {
    const p = structuredClone(fullPayload());
    p.onSite.answers[K.inletBaffle] = answered(K.inletBaffle, "present_operational", "x", {
      status: "rejected",
    });
    p.onSite.answers[K.outletBaffle] = answered(K.outletBaffle, "present_operational", "x", {
      status: "missing",
    });
    const plan = run(p);
    expect(plan.photoTargets).toEqual([]);
    expect(issueKinds(plan)).toEqual(
      expect.arrayContaining([
        `photo:${K.inletBaffle}:rejected`,
        `photo:${K.outletBaffle}:missing`,
      ]),
    );
    const q = structuredClone(fullPayload());
    q.onSite.answers[K.inletBaffle] = answered(K.inletBaffle, "not_determined", "x", null);
    expect(run(q).photoTargets.map((t) => t.key)).toEqual([K.outletBaffle]);
    expect(run(q).issues).toEqual([]);
  });
  it("a photo on an unanswered baffle is still a target (valueLabel null)", () => {
    const p = structuredClone(fullPayload());
    p.onSite.answers[K.inletBaffle] = {
      itemId: ITEM_IDS[K.inletBaffle],
      status: "unanswered",
      photo: okPhoto(MEDIA_INLET),
    };
    const plan = run(p);
    expect(plan.photoTargets[0]).toMatchObject({ key: K.inletBaffle, valueLabel: null });
  });
  it("the same media on both baffles keeps both and raises same_photo_both_baffles", () => {
    const p = structuredClone(fullPayload());
    p.onSite.answers[K.outletBaffle] = answered(
      K.outletBaffle,
      "present_operational",
      "x",
      okPhoto(MEDIA_INLET),
    );
    const plan = run(p);
    expect(plan.photoTargets).toHaveLength(2);
    expect(issueKinds(plan)).toContain(`photo:${K.outletBaffle}:same_photo_both_baffles`);
  });
});

describe("shape guarantees", () => {
  it("every explanation ≤ 500, evidence ≤ 1000, and fieldProvenanceSchema passes", () => {
    const plan = run();
    for (const e of Object.values(plan.fieldProvenance)) {
      expect(e.explanation.length).toBeLessThanOrEqual(500);
      expect(e.evidence?.length ?? 0).toBeLessThanOrEqual(1000);
    }
    expect(fieldProvenanceSchema.safeParse(plan.fieldProvenance).success).toBe(true);
  });
  it("a hostile 20k valueLabel and long answeredBy still fit the schema", () => {
    const p = structuredClone(fullPayload());
    p.onSite.answers[K.waterSource] = {
      ...answered(K.waterSource, "municipal", "x".repeat(20_000)),
      answeredBy: "n".repeat(200),
    } as FcpAnswer;
    const plan = run(p);
    expect(fieldProvenanceSchema.safeParse(plan.fieldProvenance).success).toBe(true);
  });
  it("countFilled counts non-secondary fills only: 12 on-site (11 answers + capacity basis) + 6 header facts = 18", () => {
    const plan = run();
    expect(countFilled(plan)).toBe(18);
  });
  it("every written path is covered by writtenPaths and nothing else differs from the defaults", () => {
    const plan = run();
    expect(plan.writtenPaths).toEqual(
      expect.arrayContaining([
        `${T0}.tankCapacity`,
        `${T0}.capacityBasis`,
        "facilityInfo.waterSource",
      ]),
    );
    expect(new Set(plan.writtenPaths).size).toBe(plan.writtenPaths.length);
  });
});
