import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetFieldcallConfigLogForTests, getFieldcallConfig } from "../config";

const VALID = {
  FIELDCALL_API_BASE: "https://fcp.example.test",
  FIELDCALL_API_KEY: "sk_live_TESTKEYTESTKEYTESTKEY",
  FIELDCALL_MEDIA_ORIGIN: "https://media.example.test",
  FIELDCALL_IMPORT_SINCE: "2026-12-08",
  FIELDCALL_DEFAULT_INSPECTOR_ID: "",
};
const setEnv = (over: Record<string, string> = {}) => {
  for (const [k, v] of Object.entries({ ...VALID, ...over })) vi.stubEnv(k, v);
};

describe("getFieldcallConfig", () => {
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    __resetFieldcallConfigLogForTests();
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("returns the config for valid values (trailing slash and spaces tolerated)", () => {
    setEnv({
      FIELDCALL_API_BASE: " https://fcp.example.test/ ",
      FIELDCALL_API_KEY: "  sk_live_TESTKEYTESTKEYTESTKEY ",
    });
    expect(getFieldcallConfig()).toEqual({
      base: "https://fcp.example.test",
      key: "sk_live_TESTKEYTESTKEYTESTKEY",
      mediaOrigin: "https://media.example.test",
      importSince: "2026-12-08",
      defaultInspectorId: null,
    });
  });

  it.each([
    ["key missing", { FIELDCALL_API_KEY: "" }],
    ["key not sk_live_", { FIELDCALL_API_KEY: "sk_test_TESTKEYTESTKEYTESTKEY" }],
    ["key too short", { FIELDCALL_API_KEY: "sk_live_abc" }],
    ["base http", { FIELDCALL_API_BASE: "http://fcp.example.test" }],
    ["base with a path", { FIELDCALL_API_BASE: "https://fcp.example.test/api" }],
    ["base with userinfo", { FIELDCALL_API_BASE: "https://u:p@fcp.example.test" }],
    ["media origin missing", { FIELDCALL_MEDIA_ORIGIN: "" }],
    ["media origin http", { FIELDCALL_MEDIA_ORIGIN: "http://media.example.test" }],
    ["since not a date", { FIELDCALL_IMPORT_SINCE: "2026-13-01" }],
    ["since wrong shape", { FIELDCALL_IMPORT_SINCE: "12/08/2026" }],
  ])("is null when %s", (_name, over) => {
    setEnv(over);
    expect(getFieldcallConfig()).toBeNull();
  });

  it("logs one line per bad variable, once, never a value", () => {
    setEnv({
      FIELDCALL_API_KEY: "sk_test_SECRETSECRETSECRET1",
      FIELDCALL_API_BASE: "http://x.test",
    });
    getFieldcallConfig();
    getFieldcallConfig();
    const lines = errors.mock.calls.map((c: unknown[]) => c.join(" "));
    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).toContain("FIELDCALL_API_BASE rejected: not an https origin");
    expect(lines.join("\n")).toContain("FIELDCALL_API_KEY rejected: not a valid API key");
    expect(lines.join("\n")).not.toContain("SECRET");
    expect(lines.join("\n")).not.toContain("x.test");
  });

  it("accepts a valid default inspector id; an invalid one only drops it", () => {
    setEnv({ FIELDCALL_DEFAULT_INSPECTOR_ID: "3f6ce4db-2fbc-4607-8cb6-69030e616d6b" });
    expect(getFieldcallConfig()?.defaultInspectorId).toBe("3f6ce4db-2fbc-4607-8cb6-69030e616d6b");
    __resetFieldcallConfigLogForTests();
    setEnv({ FIELDCALL_DEFAULT_INSPECTOR_ID: "not-a-uuid" });
    const cfg = getFieldcallConfig();
    expect(cfg).not.toBeNull();
    expect(cfg?.defaultInspectorId).toBeNull();
    expect(errors.mock.calls.join("\n")).toContain("FIELDCALL_DEFAULT_INSPECTOR_ID rejected");
  });
});
