import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScrape } from "@fa/connector-manual";
import { fixtureCrosswalkPath, indexFromCrosswalkFile } from "@fa/players";
import { parsePlayersPage, parseRosterForm, parseTeamPage, parseTransactionForm, residualTokens, sanitizeYahooPage, signedInIdentity } from "../src/index";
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
  it("blanks the token forms a capture can still carry, and the tool's check catches each on the raw page (audit BUG-183)", () => {
    const crumb = "Zq8vN3kT.p1";
    const forms = [
      // Entity-encoded and backslash-escaped JSON in attributes.
      `<div data-state="{&quot;crumb&quot;:&quot;${crumb}&quot;,&quot;guid&quot;:&quot;GUIDVALUE01&quot;}">x</div>`,
      `<div data-x='{\\"crumb\\":\\"${crumb}\\"}'>x</div>`,
      `<div data-x="{&#34;Crumb&#34;: &#34;${crumb}&#34;}">x</div>`,
      // A meta tag, an inline handler's request body, an unquoted input.
      `<meta name="crumb" content="${crumb}">`,
      `<a href="#" onclick="post('crumb=${crumb}&amp;week=5')">save</a>`,
      `<input type=hidden name=crumb value=${crumb}>`,
      // A guid in a comment and in a tracking pixel's address; a crumb in an encoded parameter.
      `<!-- user guid GUIDVALUE02 -->`,
      `<img src="https://sb.example.invalid/p?c1=2&amp;ns_guid=GUIDVALUE03">`,
      `<a href="/x?a=1%26crumb%3D${crumb}">x</a>`,
      `<span data-user-guid=GUIDVALUE04>x</span>`,
      // The league-notes close link of the week 13 capture: the crumb glued to the parameter before it, no separator.
      `<a href="/f1/751011/league_notes?hide[]=tool.4crumb=markactivities|${crumb}">x</a>`,
      `<a href="/f1/751011/league_notes?hide[]=tool.4&amp;crumb=markactivities|${crumb}">x</a>`,
    ];
    for (const f of forms) {
      const out = sanitizeYahooPage(f).html;
      expect(out, f).not.toContain(crumb);
      expect(out, f).not.toMatch(/GUIDVALUE/);
      expect(residualTokens(f), f).not.toEqual([]);
      expect(residualTokens(out, f), f).toEqual([]);
    }
    // The last check: the page's own crumb anywhere in the output, in a form no rule knows, stops the tool.
    const raw = renderTeamPage(team6, index, { crumb }).replace("</body>", `<span title="${crumb}">x</span></body>`);
    const out = sanitizeYahooPage(raw).html;
    expect(residualTokens(out)).toEqual([]);
    expect(residualTokens(out, raw)).toEqual(["crumb value from the saved page"]);
    // The signed-in login in its usual serialized form (`&amp;login=`) is found, so the tool blanks it elsewhere.
    expect(signedInIdentity(`<a href="https://login.yahoo.com/?.crumb=&amp;as=1&amp;login=kyle.handle&amp;src=sports">x</a>`)).toEqual(["kyle.handle"]);
  });
  it("passes the committed real pages: nothing flagged, the parsers read the same rows", () => {
    for (const [file, parse] of [["team-6-w05.html", parseTeamPage], ["players-w06.html", parsePlayersPage]] as const) {
      const raw = readFileSync(`${root}fixtures/hypeseason/yahoo/${file}`, "utf8");
      const { html } = sanitizeYahooPage(raw, { blankEmails: true });
      expect(residualTokens(raw), file).toEqual([]);
      expect(residualTokens(html, raw), file).toEqual([]);
      expect(parse(html).rows, file).toEqual(parse(raw).rows);
    }
  });
  it("empties style bodies unless asked to keep them, and every parser reads the same from the smaller page (audit H-26)", () => {
    const page = '<html><head><style id="a">.x{color:red}</style></head><body><style>\n.y{}\n</style><p>kept</p></body></html>';
    const out = sanitizeYahooPage(page);
    expect(out.html).toBe('<html><head><style id="a"></style></head><body><style></style><p>kept</p></body></html>');
    expect(out.removed).toContainEqual({ kind: "style body", count: 2 });
    expect(sanitizeYahooPage(page, { keepStyles: true }).html).toBe(page);
    for (const file of ["team-6-w05.html", "team-6-w13.html"]) {
      const raw = readFileSync(`${root}fixtures/hypeseason/yahoo/${file}`, "utf8");
      const { html } = sanitizeYahooPage(raw);
      expect(html.length, file).toBeLessThan(raw.length / 4);
      expect(parseTeamPage(html), file).toEqual(parseTeamPage(raw));
      expect(parseRosterForm(html), file).toEqual(parseRosterForm(raw));
    }
    for (const file of ["add-w13.html", "drop-w13.html"]) {
      const raw = readFileSync(`${root}fixtures/hypeseason/yahoo/${file}`, "utf8");
      expect(parseTransactionForm(sanitizeYahooPage(raw).html), file).toEqual(parseTransactionForm(raw));
    }
  });
  it("keeps scripts when asked and does not count what it did not change", () => {
    const kept = sanitizeYahooPage(raw, { keepScripts: true });
    expect(kept.html).toContain("document.cookie");
    expect(kept.html).toContain('"crumb":""');
    expect(kept.removed.find((r) => r.kind === "script body")).toBeUndefined();
    expect(sanitizeYahooPage(renderTeamPage(team6, index, { crumb: "" })).removed).toEqual([]);
  });
});
