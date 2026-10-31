import type { ReactNode } from "react";
import { NavLinks } from "@/components/NavLinks";
import { Strip } from "@/components/Strip";
import { leagueOr404 } from "@/lib/data";

export const dynamic = "force-dynamic";

const PLATFORM: Record<string, string> = { yahoo: "Yahoo", fantrax: "Fantrax", fods: "FODS", manual: "manual" };

/** Every page of one league: its name, the freshness strip for it, and the tabs. */
export default async function LeagueLayout({ children, params }: { children: ReactNode; params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const base = `/l/${l.id}`;
  const teams = Object.keys(l.registry?.teamNames ?? {}).length;
  const myTeam = l.registry?.myTeam;
  const sub = [l.sport.toUpperCase(), PLATFORM[l.platform] ?? l.platform, myTeam ? `team ${myTeam}${teams ? ` of ${teams}` : ""}` : undefined, l.registry?.mode === "observe" ? "observe only" : undefined].filter(Boolean).join(" · ");
  const tabs = [
    { href: base, label: "This week" },
    { href: `${base}/lineup`, label: "Lineup" },
    { href: `${base}/matchup`, label: "Matchup" },
    { href: `${base}/trades`, label: "Trades" },
    ...(l.sport === "nba" ? [{ href: `${base}/cap`, label: "Cap" }, { href: `${base}/league`, label: "League" }, { href: `${base}/brainstorm`, label: "Brainstorm" }] : []),
    { href: `${base}/scorecard`, label: "Scorecard" },
    { href: `${base}/activity`, label: "Activity" },
    { href: `${base}/settings`, label: "Settings" },
  ];
  return (
    <>
      <div className="leaguehead">
        <div className="wrap">
          <div className="crumb"><a href="/">Home</a> / {l.name}</div>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline", marginTop: 4, gap: 8 }}>
            <h1 className="disp" style={{ fontSize: 34 }}>{l.name}</h1>
            <div className="muted" style={{ fontSize: 14 }}>{sub}</div>
          </div>
          <div style={{ marginTop: 10 }}><Strip leagueId={l.id} /></div>
          <nav aria-label="League" className="tabs">
            <NavLinks className="tab" links={tabs} exact={[base]} />
          </nav>
        </div>
      </div>
      <main className="wrap stack">{children}</main>
    </>
  );
}
