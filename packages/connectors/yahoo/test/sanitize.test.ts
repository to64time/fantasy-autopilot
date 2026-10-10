import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape } from "@fa/connector-manual";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { parseRosterForm, parseTeamPage, residualTokens, sanitizeYahooPage } from "../src/index";
import { renderTeamPage } from "./synthetic";

const root = new URL("../../../../", import.meta.url).pathname;
const index = indexFromCrosswalkFile(fixtureCrosswalkPath(2026));
const team6 = parseScrape(readFileSync(`${root}fixtures/hypeseason/scrape-2026-w05.txt`, "utf8")).rows.filter((r) => r.team === 6);

/** The synthetic page plus the kinds of session material a real capture carries. */
function capturedPage(): string {
  const base = renderTeamPage(team6, index, { crumb: "AbC.123/xyz" });
  return base
    .replace("<body>", `<body><script>window.YAHOO={context:{"crumb":"AbC.123/xyz","guid":"USERGUID"},cookie:document.cookie};</script>`)
    .replace("</body>", `<a href="/f1/751011/6/editroster?crumb=AbC.123%2Fxyz&amp;week=5">Edit</a><div data-crumb="AbC.123/xyz">kyle@example.com</div></body>`);
}

describe("sanitizeYahooPage", () => {
  const raw = capturedPage();
  const { html, removed } = sanitizeYahooPage(raw, { blankEmails: true });

  it("blanks the crumb input, script bodies, crumb query params, data attributes, json pairs and emails", () => {
    expect(html).not.toContain("AbC.123");
    expect(html).not.toContain("USERGUID");
    expect(html).not.toContain("kyle@example.com");
    expect(html).toContain('<input type="hidden" name="crumb" value="">');
    expect(html).toContain("<script></script>");
    expect(html).toContain("editroster?crumb=&amp;week=5");
    expect(Object.fromEntries(removed.map((r) => [r.kind, r.count]))).toMatchObject({ "input crumb": 1, "script body": 1, "query crumb": 1, "attribute data-crumb": 1, email: 1 });
    expect(residualTokens(raw)).toEqual(expect.arrayContaining(["input crumb", "query crumb", "json crumb"]));
    expect(residualTokens(html)).toEqual([]);
  });
  it("leaves the roster tables and the form structure exactly as the parsers need them", () => {
    const before = parseTeamPage(raw);
    const after = parseTeamPage(html);
    expect(after.rows).toEqual(before.rows);
    expect(after.week).toBe(5);
    const form = parseRosterForm(html)!;
    expect(form.fields).toEqual([{ name: "crumb", value: "" }, { name: "week", value: "5" }, { name: "stat1", value: "S" }]);
    expect(form.controls).toEqual(parseRosterForm(raw)!.controls);
    expect(form.submit).toEqual({ name: "jsubmit", value: "Save Changes" });
  });
  it("keeps scripts when asked and does not count what it did not change", () => {
    const kept = sanitizeYahooPage(raw, { keepScripts: true });
    expect(kept.html).toContain("document.cookie");
    expect(kept.html).toContain('"crumb":""');
    expect(kept.removed.find((r) => r.kind === "script body")).toBeUndefined();
    expect(sanitizeYahooPage(renderTeamPage(team6, index, { crumb: "" })).removed).toEqual([]);
  });
});
