import { type ReactNode, Suspense } from "react";
import { NavLinks } from "@/components/NavLinks";
import { allLeagues, leagueOr404, todo } from "@/lib/data";
import { dayHeading } from "@/lib/format";
import { tabLabel, tabOrder, teamColor, teamLabel } from "@/lib/today";

export const dynamic = "force-dynamic";

/**
 * A team's page frame (Kyle, Nov 21 2026: "a tab per team"; the redesign, docs/REDESIGN.md): the band in the team's
 * color with its name and the day, a skewed tab per league (the Hawks first) and the inbox with what waits on him.
 */
export default async function TeamLayout({ children, params }: { children: ReactNode; params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  const leagues = await allLeagues();
  const tabs = (waiting: number) => [...tabOrder(leagues).map((x) => ({ href: `/app/${x.id}`, label: tabLabel(x.name).toUpperCase() })), { href: "/inbox", label: waiting ? `INBOX · ${waiting}` : "INBOX" }];
  return (
    <>
      <div className="bc-band" style={{ background: teamColor(l.id) }}>
        <div className="wrap">
          <div className="bc-head">
            <div>
              <h1 className="bc-title">{teamLabel(l.name)}</h1>
              <div className="bc-sub">{dayHeading()}</div>
            </div>
            <a className="bc-tab" href="/" aria-label="The whole site: home, activity, exceptions, system">MENU</a>
          </div>
          <nav aria-label="Teams" className="bc-tabs">
            {/* The band and the tabs show at once; the inbox's count follows when the to-do is read (audit P-07). */}
            <Suspense fallback={<NavLinks className="bc-tab" links={tabs(0)} />}>
              <CountedTabs tabs={tabs} />
            </Suspense>
          </nav>
        </div>
      </div>
      <main className="wrap stack" style={{ gap: 18 }}>{children}</main>
    </>
  );
}

/** The tabs with what waits on Kyle on the inbox's (the to-do is read once a request: the page shares it). */
async function CountedTabs({ tabs }: { tabs: (waiting: number) => Array<{ href: string; label: string }> }) {
  const items = await todo();
  return <NavLinks className="bc-tab" links={tabs(items.needsYou.length)} />;
}
