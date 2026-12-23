import type { BrowserlessUse } from "@fa/db";
import { describe, expect, it, vi } from "vitest";
import { connectBrowserless, meterConnection } from "../src/lib/browserless";

const fake = () => {
  const listeners: Array<() => void> = [];
  return { closed: 0, listeners, async close() { this.closed++; }, on(_e: "disconnected", l: () => void) { listeners.push(l); } };
};

describe("each Browserless connection is counted once (audit R-05)", () => {
  it("records the seconds when the job closes the browser, and close waits for the record", async () => {
    const uses: BrowserlessUse[] = [];
    let t = 1_000_000;
    const startedAt = new Date(t);
    const b = meterConnection(fake(), { label: "fantrax", startedAt, now: () => t, record: async (u) => { await Promise.resolve(); uses.push(u); } });
    t += 42_000;
    await b.close();
    expect(b.closed).toBe(1);
    expect(uses).toEqual([{ label: "fantrax", startedAt, seconds: 42 }]);
    // Closed again, and the far end's drop after it: still one record.
    await b.close();
    b.listeners.forEach((l) => l());
    expect(uses).toHaveLength(1);
  });

  it("a connection the far end drops is counted without a close", async () => {
    const uses: BrowserlessUse[] = [];
    let t = 0;
    const b = meterConnection(fake(), { label: "fods", startedAt: new Date(0), now: () => t, record: async (u) => void uses.push(u) });
    t = 60_000;
    b.listeners.forEach((l) => l());
    await Promise.resolve();
    expect(uses).toEqual([{ label: "fods", startedAt: new Date(0), seconds: 60 }]);
  });

  it("a record that fails never fails the job's close", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const b = meterConnection(fake(), { label: "yahoo", startedAt: new Date(), record: async () => { throw new Error("db down"); } });
    await expect(b.close()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("db down"));
    warn.mockRestore();
  });

  it("connectBrowserless meters with the label given; an injected connect without a recorder is left alone", async () => {
    const uses: BrowserlessUse[] = [];
    const metered = await connectBrowserless({ connect: async () => fake() as never, token: "tok3n-x9", url: "wss://x", label: "espn", record: async (u) => void uses.push(u) });
    await metered.close();
    expect(uses.map((u) => u.label)).toEqual(["espn"]);
    const plain = fake();
    const same = await connectBrowserless({ connect: async () => plain as never, token: "tok3n-x9", url: "wss://x" });
    await same.close();
    expect(plain.listeners).toHaveLength(0);
    // A failed connect is not a connection.
    await expect(connectBrowserless({ connect: async () => { throw new Error("no units left"); }, token: "tok3n-x9", url: "wss://x", record: async (u) => void uses.push(u) })).rejects.toThrow("no units left");
    expect(uses).toHaveLength(1);
  });
});
