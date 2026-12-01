import { describe, expect, it } from "vitest";
import { assertLocalPg } from "@/test/pg";

describe("assertLocalPg", () => {
  it("accepts 127.0.0.1 and localhost", () => {
    expect(() => assertLocalPg("postgresql://postgres@127.0.0.1:55491/x")).not.toThrow();
    expect(() => assertLocalPg("postgresql://postgres@localhost:55491/x")).not.toThrow();
  });

  it("refuses Supabase hosts", () => {
    expect(() => assertLocalPg("postgresql://postgres@db.abc.supabase.co:5432/postgres")).toThrow();
    expect(() =>
      assertLocalPg("postgresql://postgres@aws-0-us-west-1.pooler.supabase.com:6543/postgres"),
    ).toThrow();
  });

  it("refuses garbage and empty values", () => {
    expect(() => assertLocalPg("")).toThrow();
    expect(() => assertLocalPg("not a url")).toThrow();
  });

  it("does not echo the URL in the error", () => {
    try {
      assertLocalPg("postgresql://user:secretpw@db.abc.supabase.co:5432/postgres");
    } catch (e) {
      expect(String((e as Error).message)).not.toContain("secretpw");
    }
  });
});
