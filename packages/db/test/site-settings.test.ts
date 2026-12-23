import { describe, expect, it } from "vitest";
import { SettingsError, activePauses, applyAutomation, applyPreferences, clearPause, dpeInForce, holdChoicesOf, isPaused, leagues, pause, recordDpe, recordHoldChoice, recordOfferClose, resolvePreferences, settingsInForce, updateLadder, updatePreferences } from "../src/index";
import { openMemoryDb } from "../src/testing";

const now = new Date("2026-10-27T18:00:00Z");

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([
    {
      id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo",
      settings: {
        automation: { set_lineup: "recommend", add: "observe", waiver_claim: "observe" },
        automationAfterFirstSave: { set_lineup: "auto", add: "recommend", waiver_claim: "recommend" },
        protectedPlayerIds: ["00-caleb"], protectedPlayers: [{ id: "00-caleb", name: "Caleb Williams", note: "untouchable" }], hiddenPickupPositions: ["QB"],
      },
    },
    { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: { automation: { set_lineup: "auto" } } },
    { id: "gwinnett", name: "Gwinnett", sport: "mlb", platform: "fods", settings: { automation: { fa_bid: "approve", tender: "approve", restructure: "approve", roster_move: "approve" } } },
  ]);
  return h;
}
const stored = async (db: Awaited<ReturnType<typeof setup>>["db"], id: string) => (await db.select().from(leagues)).find((l) => l.id === id)!.settings;

describe("the ladder from the site", () => {
  it("sets levels up to Approve, drops the type from the after-first-save block and remembers the edit", async () => {
    const { db, close } = await setup();
    const s = await updateLadder(db, "hypeseason", { add: "recommend", set_lineup: "observe" }, "kyle:site", now);
    expect(s.automation).toEqual({ set_lineup: "observe", add: "recommend", waiver_claim: "observe" });
    // Kyle's newest choice wins over a level still waiting on the first save; the untouched type keeps its own.
    expect(s.automationAfterFirstSave).toEqual({ waiver_claim: "recommend" });
    expect(s.siteEdits).toEqual({ automation: ["add", "set_lineup"], at: now.toISOString(), by: "kyle:site" });
    expect((await settingsInForce(db, "hypeseason")).settings.automation?.set_lineup).toBe("observe");
    // Lowering an automatic level is allowed; the last type leaving the block removes it.
    expect((await updateLadder(db, "hawks", { set_lineup: "recommend" }, "kyle:site", now)).automation).toEqual({ set_lineup: "recommend" });
    expect((await updateLadder(db, "hypeseason", { waiver_claim: "off" }, "kyle:site", now)).automationAfterFirstSave).toBeUndefined();
    await close();
  });

  it("never sets auto, a trade type or an unknown level, and writes nothing when one value is refused", async () => {
    const { db, close } = await setup();
    const before = await stored(db, "hypeseason");
    await expect(updateLadder(db, "hypeseason", { add: "recommend", set_lineup: "auto" }, "kyle:site")).rejects.toThrow(/set in a chat/);
    await expect(updateLadder(db, "hypeseason", { trade_propose: "recommend" }, "kyle:site")).rejects.toThrow(/not on the ladder/);
    await expect(updateLadder(db, "hypeseason", { add: "always" }, "kyle:site")).rejects.toBeInstanceOf(SettingsError);
    await expect(updateLadder(db, "nope", { add: "off" }, "kyle:site")).rejects.toThrow(/not in the database/);
    expect(await stored(db, "hypeseason")).toEqual(before);
    await close();
  });

  it("saves a baseball league's own ladder, and only its own (audit B-07)", async () => {
    const { db, close } = await setup();
    const s = await updateLadder(db, "gwinnett", { fa_bid: "off", restructure: "recommend" }, "kyle:site", now);
    expect(s.automation).toEqual({ fa_bid: "off", tender: "approve", restructure: "recommend", roster_move: "approve" });
    expect(s.siteEdits?.automation).toEqual(["fa_bid", "restructure"]);
    expect((await settingsInForce(db, "gwinnett")).settings.automation?.fa_bid).toBe("off");
    // Back to Approve from the site; never automatic.
    expect((await updateLadder(db, "gwinnett", { fa_bid: "approve" }, "kyle:site", now)).automation?.fa_bid).toBe("approve");
    const before = await stored(db, "gwinnett");
    await expect(updateLadder(db, "gwinnett", { tender: "auto" }, "kyle:site")).rejects.toThrow(/set in a chat/);
    // A type off the league's ladder is refused: another sport's, a baseball move the page does not show, a trade.
    await expect(updateLadder(db, "gwinnett", { add: "off" }, "kyle:site")).rejects.toThrow(/not on the ladder/);
    await expect(updateLadder(db, "gwinnett", { roster_move: "off" }, "kyle:site")).rejects.toThrow(/not on the ladder/);
    await expect(updateLadder(db, "gwinnett", { trade_propose: "off" }, "kyle:site")).rejects.toThrow(/not on the ladder/);
    expect(await stored(db, "gwinnett")).toEqual(before);
    // The football league does not take the baseball moves, and the Hawks only their lineups.
    await expect(updateLadder(db, "hypeseason", { fa_bid: "off" }, "kyle:site")).rejects.toThrow(/not on the ladder/);
    await expect(updateLadder(db, "hawks", { add: "off" }, "kyle:site")).rejects.toThrow(/not on the ladder/);
    await close();
  });

  it("Set up database keeps the site's levels and leaves them out of the file's after-first-save block, unless overwriting", async () => {
    const { db, close } = await setup();
    await updateLadder(db, "hypeseason", { set_lineup: "observe" }, "kyle:site", now);
    const file = { set_lineup: "recommend", add: "observe", waiver_claim: "observe" } as const;
    const fileAfter = { set_lineup: "auto", add: "recommend", waiver_claim: "recommend" } as const;
    const kept = await applyAutomation(db, "hypeseason", file, { afterFirstSave: fileAfter });
    expect(kept.automation?.set_lineup).toBe("observe");
    expect(kept.automationAfterFirstSave).toEqual({ add: "recommend", waiver_claim: "recommend" });
    const back = await applyAutomation(db, "hypeseason", file, { afterFirstSave: fileAfter, overwrite: true });
    expect(back.automation?.set_lineup).toBe("recommend");
    expect(back.automationAfterFirstSave).toEqual(fileAfter);
    expect(back.siteEdits?.automation).toEqual([]);
    await close();
  });
});

describe("the preferences from the site", () => {
  it("replaces what it is given, checks every value and remembers which keys the site set", async () => {
    const { db, close } = await setup();
    const s = await updatePreferences(db, "hypeseason", {
      protectedPlayers: [{ id: "00-caleb", name: "Caleb Williams", note: "untouchable" }, { id: "00-jeanty", name: "Ashton Jeanty" }, { id: "00-jeanty", name: "Ashton Jeanty" }],
      hiddenPickupPositions: ["K", "QB"],
      declinedTrades: [{ team: 3, give: [" Emeka Egbuka "], get: ["Matthew Stafford"], date: "2026-10-27", note: "no" }],
      valuableMargin: 12,
      stashMargin: null,
    }, "kyle:site", now);
    expect(s.protectedPlayerIds).toEqual(["00-caleb", "00-jeanty"]);
    expect(s.protectedPlayers?.[1]).toEqual({ id: "00-jeanty", name: "Ashton Jeanty" });
    expect(s.hiddenPickupPositions).toEqual(["QB", "K"]);
    expect(s.declinedTrades).toEqual([{ team: 3, give: ["Emeka Egbuka"], get: ["Matthew Stafford"], date: "2026-10-27", note: "no" }]);
    expect(s.valuableMargin).toBe(12);
    expect("stashMargin" in s).toBe(false);
    expect(s.siteEdits?.preferences).toEqual(["declinedTrades", "hiddenPickupPositions", "protectedPlayers", "stashMargin", "valuableMargin"]);
    expect(s.automation).toEqual({ set_lineup: "recommend", add: "observe", waiver_claim: "observe" }); // the ladder untouched
    const before = await stored(db, "hypeseason");
    await expect(updatePreferences(db, "hypeseason", { hiddenPickupPositions: ["QB", "FB"] }, "kyle:site")).rejects.toThrow(/not a position: FB/);
    await expect(updatePreferences(db, "hypeseason", { valuableMargin: 500 }, "kyle:site")).rejects.toThrow(/0 to 100/);
    await expect(updatePreferences(db, "hypeseason", { pendingTrades: [{ note: "nothing else" }] }, "kyle:site")).rejects.toThrow(/name a team or the players/);
    await expect(updatePreferences(db, "hypeseason", { pendingTrades: [{ team: 99 }] }, "kyle:site")).rejects.toThrow(/1-40/);
    await expect(updatePreferences(db, "hypeseason", { pendingTrades: [{ team: 4, date: "Oct 27" }] }, "kyle:site")).rejects.toThrow(/YYYY-MM-DD/);
    expect(await stored(db, "hypeseason")).toEqual(before);
    await close();
  });

  it("Set up database keeps a preference set on the site and writes the rest from the file, unless overwriting", async () => {
    const { db, close } = await setup();
    await updatePreferences(db, "hypeseason", { protectedPlayers: [{ id: "00-jeanty", name: "Ashton Jeanty" }] }, "kyle:site", now);
    const file = resolvePreferences({ protectedPlayers: [{ name: "Caleb Williams", position: "QB" }], hiddenPickupPositions: ["QB", "K"], valuableMargin: 9 }, (p) => (p.name === "Caleb Williams" ? { id: "00-caleb", name: "Caleb Williams" } : undefined));
    const kept = await applyPreferences(db, "hypeseason", file);
    expect(kept.protectedPlayerIds).toEqual(["00-jeanty"]);
    expect(kept.protectedPlayers).toEqual([{ id: "00-jeanty", name: "Ashton Jeanty" }]);
    expect(kept.hiddenPickupPositions).toEqual(["QB", "K"]);
    expect(kept.valuableMargin).toBe(9);
    const back = await applyPreferences(db, "hypeseason", file, { overwrite: true });
    expect(back.protectedPlayerIds).toEqual(["00-caleb"]);
    expect(back.siteEdits?.preferences).toEqual([]);
    await close();
  });
});

describe("pauses from the site", () => {
  it("lists the league's own and global pauses in force, and an unpause takes effect", async () => {
    const { db, close } = await setup();
    const lineups = await pause(db, { leagueId: "hypeseason", actionType: "set_lineup", reason: "bye week", createdBy: "kyle:site" });
    await pause(db, { leagueId: "hawks", reason: "other league", createdBy: "kyle:site" });
    const all = await pause(db, { reason: "everything", createdBy: "kyle:site" });
    expect((await activePauses(db, "hypeseason")).map((p) => p.id).sort()).toEqual([lineups, all].sort());
    await clearPause(db, all);
    expect(await isPaused(db, "hypeseason", "set_lineup")).toBe(true);
    expect(await isPaused(db, "hypeseason", "add")).toBe(false);
    await clearPause(db, lineups);
    expect(await activePauses(db, "hypeseason")).toEqual([]);
    await close();
  });
});

describe("Done and Dead on the open offers list (build E, Dec 3 2026)", () => {
  const row = { key: "D095YV7KX6U", offerId: "D095YV7KX6U:1796331443.333429", teamId: "n8oc3tr2mo1jpstj", teamName: "Denver Nuggets" };
  it("appends a close once per offer, keeps the other settings, and Reopen removes the row's closes", async () => {
    const { db, close } = await setup();
    expect(await recordOfferClose(db, "hawks", { ...row, how: "dead" }, "kyle:site", now)).toEqual({ changed: true });
    // The same close again changes nothing; Done after Dead on the same offer is a new choice.
    expect(await recordOfferClose(db, "hawks", { ...row, how: "dead" }, "kyle:site", now)).toEqual({ changed: false });
    expect(await recordOfferClose(db, "hawks", { ...row, how: "done" }, "kyle:site", now)).toEqual({ changed: true });
    const s = await stored(db, "hawks");
    expect(s.automation).toEqual({ set_lineup: "auto" });
    expect(s.offerCloses?.map((c) => c.how)).toEqual(["dead", "done"]);
    expect(s.offerCloses?.[0]).toEqual({ ...row, how: "dead", at: now.toISOString(), by: "kyle:site" });
    expect(await recordOfferClose(db, "hawks", { ...row, how: "open" }, "kyle:site", now)).toEqual({ changed: true });
    expect((await stored(db, "hawks")).offerCloses).toEqual([]);
    expect(await recordOfferClose(db, "hawks", { ...row, how: "open" }, "kyle:site", now)).toEqual({ changed: false });
    await close();
  });

  it("a row is its conversation and its team: Reopen removes a close stored under the older key form, never another team's (audit B-48)", async () => {
    const { db, close } = await setup();
    const den = { offerId: "G1:2.0", teamId: "n8oc3tr2mo1jpstj", teamName: "Denver Nuggets" };
    const bos = { offerId: "G1:1.0", teamId: "n506h542mo1jpstj", teamName: "Boston Celtics" };
    // Stored before the fix: Boston's row under the bare conversation, Denver's with the team suffix.
    await recordOfferClose(db, "hawks", { ...bos, key: "G1", how: "dead" }, "kyle:site", now);
    await recordOfferClose(db, "hawks", { ...den, key: "G1", how: "dead" }, "kyle:site", now);
    // The same close under today's key is the same row: nothing new is stored.
    expect(await recordOfferClose(db, "hawks", { ...den, key: `G1|${den.teamId}`, how: "dead" }, "kyle:site", now)).toEqual({ changed: false });
    expect(await recordOfferClose(db, "hawks", { ...den, key: `G1|${den.teamId}`, how: "open" }, "kyle:site", now)).toEqual({ changed: true });
    expect((await stored(db, "hawks")).offerCloses?.map((c) => c.teamName)).toEqual(["Boston Celtics"]);
    await close();
  });

  it("refuses anything but done, dead or open, and empty or control-character text", async () => {
    const { db, close } = await setup();
    await expect(recordOfferClose(db, "hawks", { ...row, how: "maybe" as "done" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    await expect(recordOfferClose(db, "hawks", { ...row, key: " ", how: "done" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    await expect(recordOfferClose(db, "hawks", { ...row, teamName: "Den\u0007ver", how: "done" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    expect((await stored(db, "hawks")).offerCloses).toBeUndefined();
    await close();
  });
});

describe("Keep / Renounce on a cap hold (build F, Dec 5 2026)", () => {
  it("keeps one record per player, the newest choice, and Board's call removes it", async () => {
    const { db, close } = await setup();
    expect(await recordHoldChoice(db, "hawks", { name: "Kyle Kuzma", choice: "renounce" }, "kyle:site", now)).toEqual({ changed: true });
    expect(await recordHoldChoice(db, "hawks", { name: "Kyle Kuzma", choice: "renounce" }, "kyle:site", now)).toEqual({ changed: false });
    expect(await recordHoldChoice(db, "hawks", { name: "Precious Achiuwa", choice: "keep" }, "kyle:site", now)).toEqual({ changed: true });
    expect(await recordHoldChoice(db, "hawks", { name: "Kyle Kuzma", choice: "keep" }, "kyle:site", now)).toEqual({ changed: true });
    const s = await stored(db, "hawks");
    expect(s.automation).toEqual({ set_lineup: "auto" });
    expect(s.holdChoices).toEqual([
      { name: "Precious Achiuwa", choice: "keep", at: now.toISOString(), by: "kyle:site" },
      { name: "Kyle Kuzma", choice: "keep", at: now.toISOString(), by: "kyle:site" },
    ]);
    expect(holdChoicesOf(s)).toEqual({ "Precious Achiuwa": "keep", "Kyle Kuzma": "keep" });
    expect(await recordHoldChoice(db, "hawks", { name: "Kyle Kuzma", choice: "default" }, "kyle:site", now)).toEqual({ changed: true });
    expect(await recordHoldChoice(db, "hawks", { name: "Kyle Kuzma", choice: "default" }, "kyle:site", now)).toEqual({ changed: false });
    expect(holdChoicesOf(await stored(db, "hawks"))).toEqual({ "Precious Achiuwa": "keep" });
    expect(holdChoicesOf(undefined)).toEqual({});
    // A sign-and-trade is a switch too (Kyle, Dec 5 2026: "Checker + summer plan").
    expect(await recordHoldChoice(db, "hawks", { name: "Kyle Kuzma", choice: "sign-and-trade" }, "kyle:site", now)).toEqual({ changed: true });
    expect(holdChoicesOf(await stored(db, "hawks"))["Kyle Kuzma"]).toBe("sign-and-trade");
    await close();
  });

  it("refuses anything but keep, renounce or default, and empty or control-character names", async () => {
    const { db, close } = await setup();
    await expect(recordHoldChoice(db, "hawks", { name: "Kyle Kuzma", choice: "trade" as "keep" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    await expect(recordHoldChoice(db, "hawks", { name: " ", choice: "keep" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    await expect(recordHoldChoice(db, "hawks", { name: "Ky\u0007le", choice: "keep" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    expect((await stored(db, "hawks")).holdChoices).toBeUndefined();
    await close();
  });
});

describe("the Disabled Player Exception (Kyle, Dec 5 2026: \"Flag + use once approved\")", () => {
  const simmons = { player: "Ben Simmons", season: "2026-27" };
  it("a flag is kept once and never undoes Kyle's Approved; Used and Clear follow", async () => {
    const { db, close } = await setup();
    expect(await recordDpe(db, "hawks", { ...simmons, status: "flagged", amount: 2_695_350, why: "ESPN expects him back Oct 1, 2027", until: "2027-01-15" }, "system:hawks-daily", now)).toEqual({ changed: true });
    expect(await recordDpe(db, "hawks", { ...simmons, status: "flagged", amount: 1 }, "system:hawks-daily", now)).toEqual({ changed: false });
    expect(dpeInForce(await stored(db, "hawks"), { season: "2026-27", today: "2026-12-10" })).toBeUndefined();
    expect(await recordDpe(db, "hawks", { ...simmons, status: "approved" }, "kyle:site", now)).toEqual({ changed: true });
    expect(await recordDpe(db, "hawks", { ...simmons, status: "flagged" }, "system:hawks-daily", now)).toEqual({ changed: false });
    const s = await stored(db, "hawks");
    expect(s.dpes).toEqual([{ ...simmons, status: "approved", amount: 2_695_350, why: "ESPN expects him back Oct 1, 2027", until: "2027-01-15", at: now.toISOString(), by: "kyle:site" }]);
    expect(dpeInForce(s, { season: "2026-27", today: "2027-01-15" })).toEqual({ player: "Ben Simmons", amount: 2_695_350 });
    // It expires at the trade deadline, and is for its own season only.
    expect(dpeInForce(s, { season: "2026-27", today: "2027-01-16" })).toBeUndefined();
    expect(dpeInForce(s, { season: "2027-28", today: "2026-12-10" })).toBeUndefined();
    expect(await recordDpe(db, "hawks", { ...simmons, status: "used" }, "kyle:site", now)).toEqual({ changed: true });
    expect(dpeInForce(await stored(db, "hawks"), { season: "2026-27", today: "2026-12-10" })).toBeUndefined();
    expect(await recordDpe(db, "hawks", { ...simmons, status: "clear" }, "kyle:site", now)).toEqual({ changed: true });
    expect(await recordDpe(db, "hawks", { ...simmons, status: "clear" }, "kyle:site", now)).toEqual({ changed: false });
    expect((await stored(db, "hawks")).dpes).toEqual([]);
    await close();
  });

  it("without a stored deadline, the caller's applies; bad input is refused", async () => {
    const { db, close } = await setup();
    await recordDpe(db, "hawks", { ...simmons, status: "approved", amount: 2_000_000 }, "kyle:site", now);
    const s = await stored(db, "hawks");
    expect(dpeInForce(s, { season: "2026-27", today: "2027-01-20" })).toEqual({ player: "Ben Simmons", amount: 2_000_000 });
    expect(dpeInForce(s, { season: "2026-27", today: "2027-01-20", deadline: "2027-01-15" })).toBeUndefined();
    await expect(recordDpe(db, "hawks", { ...simmons, status: "granted" as "approved" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    await expect(recordDpe(db, "hawks", { ...simmons, season: "2026", status: "approved" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    await expect(recordDpe(db, "hawks", { ...simmons, status: "approved", amount: -5 }, "kyle:site", now)).rejects.toThrow(SettingsError);
    await expect(recordDpe(db, "hawks", { ...simmons, status: "approved", until: "Jan 15" }, "kyle:site", now)).rejects.toThrow(SettingsError);
    // An approved DPE without an amount is not one the checks can use.
    await recordDpe(db, "hawks", { player: "Other", season: "2026-27", status: "approved" }, "kyle:site", now);
    expect(dpeInForce(await stored(db, "hawks"), { season: "2026-27", today: "2026-12-10" })).toEqual({ player: "Ben Simmons", amount: 2_000_000 });
    await close();
  });
});
