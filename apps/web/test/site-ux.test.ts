/**
 * The site's small UX fixes of the Dec 17 2026 audit: the pending state of a tapped button (U-01), a refused
 * lineup's choices carried back to the editor (U-06), and the styles they rest on (U-07).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LINEUP_CHOICES_PARAM, lineupChoicesParam, parseLineupChoices } from "../lib/own-moves-form";
import { PENDING_TEXT, isActForm, markPending } from "../lib/pending";

const css = readFileSync(join(import.meta.dirname, "..", "app", "globals.css"), "utf8");

describe("a tapped button's pending state (audit U-01)", () => {
  const button = (text: string, disabled = false) => {
    const attrs = new Map<string, string>();
    return { disabled, textContent: text as string | null, attrs, setAttribute: (n: string, v: string) => void attrs.set(n, v), removeAttribute: (n: string) => void attrs.delete(n) };
  };
  const keep = (b: ReturnType<typeof button>) => {
    const was = b.textContent;
    return () => void (b.textContent = was);
  };

  it("only guards the site's own button posts", () => {
    expect(isActForm("/api/act/decideMove", "post")).toBe(true);
    expect(isActForm("/api/act/stopAutopilot", "POST")).toBe(true);
    // The sign-in form (a server action), a filter (GET) and anything off the fixed address are left alone.
    for (const [action, method] of [[null, "post"], ["", "post"], ["/api/act/decideMove", "get"], ["/api/act/decideMove", null], ["/l/hawks/league", "get"], ["https://evil.example/api/act/x", "post"], ["/api/act/a/b", "post"]] as const) expect(isActForm(action, method), `${action} ${method}`).toBe(false);
  });

  it("turns the form's buttons off, marks the tapped one, and puts everything back", () => {
    const approve = button("Approve");
    const reject = button("Reject");
    const reading = button("Reading…", true);
    const undo = markPending([approve, reject, reading], approve, keep);
    expect([approve.disabled, reject.disabled, reading.disabled]).toEqual([true, true, true]);
    expect(approve.textContent).toBe(PENDING_TEXT);
    expect(approve.attrs.get("aria-busy")).toBe("true");
    expect(reject.textContent).toBe("Reject");
    undo();
    expect([approve.disabled, reject.disabled]).toEqual([false, false]);
    expect(approve.textContent).toBe("Approve");
    expect(approve.attrs.has("aria-busy")).toBe(false);
    // A button the page itself had turned off stays off.
    expect(reading.disabled).toBe(true);
  });

  it("is mounted once for every page, and a disabled button looks off (audit U-07)", () => {
    expect(readFileSync(join(import.meta.dirname, "..", "app", "layout.tsx"), "utf8")).toContain("<PendingButtons />");
    expect(css).toMatch(/\.btn:disabled/);
    // Dimmed rows are dimmed by color: no opacity on text.
    expect(css).not.toMatch(/\.prow\.dim\s*\{\s*opacity/);
    expect(readFileSync(join(import.meta.dirname, "..", "app", "l", "[league]", "lineup", "page.tsx"), "utf8")).not.toMatch(/opacity: flag/);
  });
});

describe("a refused lineup's choices (audit U-06)", () => {
  const roster = [{ id: "nfl.p.1" }, { id: "nfl.p.2" }, { id: "nfl.p.3" }] as never as Parameters<typeof lineupChoicesParam>[1];
  const form = (entries: Record<string, string>) => ({ get: (n: string) => entries[n] ?? null });

  it("go to the address and come back as the editor's defaults", () => {
    const param = lineupChoicesParam(form({ "slot:nfl.p.1": "QB", "slot:nfl.p.2": "W/R/T", "slot:nfl.p.3": "BN", "slot:someone-else": "QB" }), roster);
    expect(param).toBe("nfl.p.1~QB,nfl.p.2~W/R/T,nfl.p.3~BN");
    const back = new URLSearchParams({ [LINEUP_CHOICES_PARAM]: param }).toString();
    expect(parseLineupChoices(new URLSearchParams(back).get(LINEUP_CHOICES_PARAM)!)).toEqual(new Map([["nfl.p.1", "QB"], ["nfl.p.2", "W/R/T"], ["nfl.p.3", "BN"]]));
  });
  it("leaves out what is not a slot word, and reads nothing from a broken parameter", () => {
    expect(lineupChoicesParam(form({ "slot:nfl.p.1": "<script>", "slot:nfl.p.2": "" }), roster)).toBe("");
    expect(parseLineupChoices(undefined).size).toBe(0);
    expect(parseLineupChoices("garbage,~QB,nfl.p.1~<b>,nfl.p.2~RB")).toEqual(new Map([["nfl.p.2", "RB"]]));
    expect(parseLineupChoices("x".repeat(3000)).size).toBe(0);
  });
});

describe("the fonts are the site's own files (audit O-05)", () => {
  const layout = readFileSync(join(import.meta.dirname, "..", "app", "layout.tsx"), "utf8");
  it("asks Google for nothing on a page load: no stylesheet link, no preconnect", () => {
    expect(layout).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com|rel="stylesheet"/);
    expect(layout).toMatch(/from "next\/font\/google"/);
    // Both families, Archivo with its italic (the display numbers), set on the page as the variables the styles read.
    expect(layout).toMatch(/Archivo\(\{[^}]*style: \["normal", "italic"\][^}]*variable: "--font-archivo"/);
    expect(layout).toMatch(/Inter\(\{[^}]*variable: "--font-inter"/);
    expect(layout).toMatch(/<html lang="en" className=\{`\$\{archivo\.variable\} \$\{inter\.variable\}`\}>/);
  });
  it("the styles read them through those variables, with the old names as the fallback", () => {
    expect(css).toMatch(/--display: var\(--font-archivo\), "Archivo",/);
    expect(css).toMatch(/--body: var\(--font-inter\), "Inter",/);
  });
});

describe("reasons a phone can open (audit U-02)", () => {
  const page = (...p: string[]) => readFileSync(join(import.meta.dirname, "..", ...p), "utf8");
  it("no reason is left in a hover title on the Plan, Scorecard, Brainstorm, Trades and Contracts views", () => {
    for (const p of [["app", "l", "[league]", "plan", "page.tsx"], ["app", "l", "[league]", "scorecard", "page.tsx"], ["components", "HawksTrades.tsx"], ["components", "ContractsBoard.tsx"]]) expect(page(...p), p.join("/")).not.toMatch(/\btitle=/);
    // Brainstorm keeps one title, the Like button's hint, which its aria-label and the page's text also say.
    expect(page("app", "l", "[league]", "brainstorm", "page.tsx").match(/\btitle=/g)).toHaveLength(1);
  });
});
