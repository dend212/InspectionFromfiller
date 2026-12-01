import { describe, expect, it } from "vitest";
import { importSourceOf } from "../import-source";

describe("importSourceOf", () => {
  it.each([
    [{}, null],
    [{ workizJobId: null, fcpJobId: null }, null],
    [{ workizJobId: "", fcpJobId: "" }, null],
    [{ workizJobId: "AB12CD" }, "workiz"],
    [{ fcpJobId: "3f6ce4db-2fbc-4607-8cb6-69030e616d6b" }, "fieldcall"],
    [{ workizJobId: "AB12CD", fcpJobId: "3f6ce4db-2fbc-4607-8cb6-69030e616d6b" }, "fieldcall"],
  ])("%j → %s", (row, expected) => {
    expect(importSourceOf(row)).toBe(expected);
  });
});
