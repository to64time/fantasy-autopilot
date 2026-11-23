/** Several JSON documents in one Browserless connection (`fetchJsonsInBrowser`): Browserless bills per connection. */
import { describe, expect, it } from "vitest";
import { type JsonBrowser, fetchJsonsInBrowser } from "../src/lib/browserless";

function fakeBrowser(answers: Record<string, { status: number; body: string }>, log: string[]): () => Promise<JsonBrowser> {
  return async () => {
    log.push("connect");
    return {
      newContext: async () => ({
        newPage: async () => ({
          goto: async (url: string) => {
            log.push(url);
            const a = answers[url];
            if (!a) throw new Error(`timeout on ${url}`);
            return { status: () => a.status, text: async () => a.body, headers: () => ({ server: "fake" }) };
          },
          evaluate: async () => {
            throw new Error("not used");
          },
        }),
      }),
      close: async () => void log.push("close"),
    };
  };
}

describe("fetchJsonsInBrowser", () => {
  it("one connection for every document; a failed one is reported and the others go on", async () => {
    const log: string[] = [];
    const out = await fetchJsonsInBrowser(["u1", "u2", "u3"], { connect: fakeBrowser({ u1: { status: 200, body: '{"a":1}' }, u3: { status: 404, body: "<h1>Not found</h1>" } }, log) });
    expect(log).toEqual(["connect", "u1", "u2", "u3", "close"]);
    expect(out).toEqual([{ url: "u1", json: { a: 1 } }, { url: "u2", error: "timeout on u2" }, { url: "u3", error: "HTTP 404 from u3 (server fake): Not found" }]);
  });

  it("stops reading at its time budget and says which were not read", async () => {
    const log: string[] = [];
    let t = 0;
    const out = await fetchJsonsInBrowser(["u1", "u2"], { connect: fakeBrowser({ u1: { status: 200, body: "{}" }, u2: { status: 200, body: "{}" } }, log), budgetMs: 1000, now: () => (t += 800) });
    expect(out.map((r) => r.error ?? "ok")).toEqual(["ok", "not read: the session's time budget ran out"]);
    expect(log).toEqual(["connect", "u1", "close"]);
  });
});
