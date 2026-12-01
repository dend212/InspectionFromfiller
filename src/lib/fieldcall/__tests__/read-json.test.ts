import { describe, expect, it } from "vitest";
import { checkBodyHeaders, MAX_JSON_BODY_BYTES, readJsonBody } from "../read-json";

const req = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", headers, body });
const json = (body: unknown, extra: Record<string, string> = {}) =>
  req(JSON.stringify(body), { "Content-Type": "application/json", ...extra });
const padded = (bytes: number) => {
  const base = JSON.stringify({ a: 1 });
  return base.slice(0, -1) + " ".repeat(bytes - base.length) + "}";
};

describe("readJsonBody", () => {
  it("parses JSON, with a charset, in any case, and +json types", async () => {
    expect(await readJsonBody(json({ a: 1 }))).toEqual({ ok: true, value: { a: 1 } });
    for (const type of [
      "application/json; charset=utf-8",
      "Application/JSON",
      "application/vnd.api+json",
    ]) {
      const r = await readJsonBody(req('{"a":1}', { "Content-Type": type }));
      expect(r).toEqual({ ok: true, value: { a: 1 } });
    }
  });
  it.each([
    ["text/plain", "text/plain"],
    ["a form post", "application/x-www-form-urlencoded"],
    ["multipart", "multipart/form-data; boundary=x"],
    ["a lookalike", "application/jsonp"],
    ["text/json", "text/json"],
  ])("415 for %s, before the body is read", async (_n, type) => {
    const r = await readJsonBody(req('{"a":1}', { "Content-Type": type }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(415);
      expect((await r.response.json()).code).toBe("unsupported_media_type");
    }
  });
  it("415 when there is no content type at all", async () => {
    const r = await readJsonBody(
      new Request("http://localhost/x", {
        method: "POST",
        body: '{"a":1}',
        headers: { "Content-Type": "" },
      }),
    );
    expect(!r.ok && r.response.status).toBe(415);
  });
  it("accepts exactly the cap and refuses one byte more (413)", async () => {
    const ok = await readJsonBody(
      req(padded(MAX_JSON_BODY_BYTES), { "Content-Type": "application/json" }),
    );
    expect(ok).toEqual({ ok: true, value: { a: 1 } });
    const big = await readJsonBody(
      req(padded(MAX_JSON_BODY_BYTES + 1), { "Content-Type": "application/json" }),
    );
    expect(!big.ok && big.response.status).toBe(413);
  });
  it("413 from the length header alone, without reading", async () => {
    const r = await readJsonBody(
      json({ a: 1 }, { "Content-Length": String(MAX_JSON_BODY_BYTES + 1) }),
    );
    expect(!r.ok && r.response.status).toBe(413);
  });
  it("413 when a stream goes over the cap with no or a false length header", async () => {
    const chunk = new TextEncoder().encode(" ".repeat(4096));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 5) return controller.close();
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    const request = new Request("http://localhost/x", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
      // @ts-expect-error Node's fetch needs duplex for a stream body
      duplex: "half",
    });
    const r = await readJsonBody(request);
    expect(!r.ok && r.response.status).toBe(413);
    expect(sent).toBeLessThan(6);
  });
  it("a body that is not valid JSON, or empty, gives null (the caller answers 400)", async () => {
    expect(await readJsonBody(req("{nope", { "Content-Type": "application/json" }))).toEqual({
      ok: true,
      value: null,
    });
    expect(await readJsonBody(req("", { "Content-Type": "application/json" }))).toEqual({
      ok: true,
      value: null,
    });
  });
  it("the messages are plain", async () => {
    const r = await readJsonBody(req("x", { "Content-Type": "text/plain" }));
    if (!r.ok)
      expect((await r.response.json()).error).toBe(
        "That request wasn't sent as JSON. Reload the page and try again.",
      );
  });
});

describe("checkBodyHeaders (routes that read no body)", () => {
  it("passes a request with no body, with or without a content type", () => {
    expect(checkBodyHeaders(new Request("http://localhost/x", { method: "POST" }))).toBeNull();
    expect(checkBodyHeaders(req(null, { "Content-Type": "text/plain" }))).toBeNull();
  });
  it("passes a small JSON body", () => {
    expect(checkBodyHeaders(json({ a: 1 }))).toBeNull();
  });
  it("415 for a body that is not JSON, 413 for one over the cap", () => {
    expect(checkBodyHeaders(req("hello", { "Content-Type": "text/plain" }))?.status).toBe(415);
    expect(checkBodyHeaders(req("hello"))?.status).toBe(415);
    expect(checkBodyHeaders(json({ a: 1 }, { "Content-Length": "10241" }))?.status).toBe(413);
    expect(
      checkBodyHeaders(
        req("x".repeat(10241), { "Content-Type": "application/json", "Content-Length": "10241" }),
      )?.status,
    ).toBe(413);
  });
});
