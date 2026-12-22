import { type ReactNode, Suspense } from "react";
import { NavLinks } from "@/components/NavLinks";
import { Strip } from "@/components/Strip";
import { TabGroups } from "@/components/TabGroups";
import { leagueOr404 } from "@/lib/data";
import { leagueTabs } from "@/lib/league-tabs";
import { teamColor, teamLabel } from "@/lib/today";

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
  const tabs = leagueTabs(l.sport, base);
  return (
    <>
      <div className="bc-band" style={{ background: teamColor(l.id) }}>
        <div className="wrap">
          <div className="bc-head">
            <div style={{ minWidth: 0 }}>
              <h1 className="bc-title">{teamLabel(l.name)}</h1>
              <div className="bc-sub">{sub}</div>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
              <a className="bc-tab" href={`/app/${l.id}`}>TODAY</a>
              <a className="bc-tab" href="/" aria-label="The whole site: home, activity, exceptions, system">MENU</a>
            </div>
          </div>
          {tabs.kind === "grouped" ? (
            <TabGroups label="League" groups={tabs.groups} exact={[base]} />
          ) : (
            <nav aria-label="League" className="tabs band-tabs">
              <NavLinks className="tab" links={tabs.links} exact={[base]} />
            </nav>
          )}
        </div>
      </div>
      <main className="wrap stack">
        {/* The strip's reads do not hold the band and the tabs back (audit P-07): they are on screen at once. */}
        <Suspense fallback={<ul className="strip chips" aria-hidden="true"><li><span className="pill"><span className="dot" />Checking the data…</span></li></ul>}>
          <Strip leagueId={l.id} />
        </Suspense>
        {children}
      </main>
    </>
  );
}
