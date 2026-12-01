import { describe, expect, it } from "vitest";
import { chooseInspector, isOnJob, shortNames } from "../inspector";

const U = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DEFAULT = "33333333-3333-4333-8333-333333333333";

describe("chooseInspector", () => {
  it("field_tech is always their own inspector", () => {
    expect(chooseInspector({ role: "field_tech", userId: U, defaultInspectorId: DEFAULT })).toEqual(
      { kind: "self" },
    );
    expect(
      chooseInspector({
        role: "field_tech",
        userId: U,
        requestedId: U,
        defaultInspectorId: DEFAULT,
      }),
    ).toEqual({
      kind: "self",
    });
  });
  it("field_tech naming someone else is refused", () => {
    expect(
      chooseInspector({
        role: "field_tech",
        userId: U,
        requestedId: OTHER,
        defaultInspectorId: DEFAULT,
      }),
    ).toEqual({
      kind: "not_allowed",
    });
  });
  it.each([
    "office_staff",
    "admin",
  ] as const)("%s: requested id wins, else the default, else required", (role) => {
    expect(
      chooseInspector({ role, userId: U, requestedId: OTHER, defaultInspectorId: DEFAULT }),
    ).toEqual({
      kind: "chosen",
      id: OTHER,
    });
    expect(chooseInspector({ role, userId: U, defaultInspectorId: DEFAULT })).toEqual({
      kind: "chosen",
      id: DEFAULT,
    });
    expect(chooseInspector({ role, userId: U, defaultInspectorId: null })).toEqual({
      kind: "required",
    });
  });
});

describe("isOnJob", () => {
  const techs = [{ email: "  Mike.Ruiz@Example.com " }, { email: "ana@example.com" }];
  it("matches ignoring case and spaces", () => {
    expect(isOnJob("mike.ruiz@example.COM", techs)).toBe(true);
    expect(isOnJob(" ANA@example.com ", techs)).toBe(true);
  });
  it("is false for other people, empty and null emails", () => {
    expect(isOnJob("bob@example.com", techs)).toBe(false);
    expect(isOnJob(null, techs)).toBe(false);
    expect(isOnJob("", [{ email: "" }])).toBe(false);
  });
});

describe("shortNames", () => {
  it("shortens, keeps single words, de-duplicates in order", () => {
    expect(shortNames(["Mike Ruiz", "mike ruiz", "Ana"])).toEqual(["Mike R.", "Ana"]);
  });
  it("skips blanks and uses the last word for the initial", () => {
    expect(shortNames(["", "  ", "Mary Ann Smith"])).toEqual(["Mary S."]);
  });
});
