import { Flash } from "@/components/Flash";
import { LeagueCards } from "@/components/LeagueCards";
import { Strip } from "@/components/Strip";
import { StopSwitch } from "@/components/StopSwitch";
import { TodoList } from "@/components/TodoList";
import { globalStop } from "@fa/db";
import { db } from "@/lib/db";
import { allLeagues, todo } from "@/lib/data";
import { dayHeading } from "@/lib/format";
import { headline, waitingByLeague } from "@/lib/todo";
import { NavLinks } from "@/components/NavLinks";
import { tabLabel, tabOrder } from "@/lib/today";

export const dynamic = "force-dynamic";

/** Home (Kyle, Oct 22 2026: the to-do across leagues on top, the leagues below). */
export default async function Home({ searchParams }: { searchParams: Promise<{ flash?: string; tone?: string }> }) {
  const [leagues, items, stop] = await Promise.all([allLeagues(), todo(), globalStop(db())]);
  // An exception with no league holds every league: it counts on every card, as in the headline (audit BUG-231).
  const waiting = waitingByLeague(items.needsYou, leagues.map((l) => l.id));
  const teamTabs = [...tabOrder(leagues).map((l) => ({ href: `/app/${l.id}`, label: tabLabel(l.name).toUpperCase() })), { href: "/inbox", label: items.needsYou.length ? `INBOX · ${items.needsYou.length}` : "INBOX" }];
  const pages = [{ href: "/autopilot", label: stop ? "Autopilot · stopped" : "Autopilot" }, { href: "/report", label: "Report" }, { href: "/baseball", label: "Baseball" }, { href: "/activity", label: "Activity" }, { href: "/exceptions", label: "Exceptions" }, { href: "/system", label: "System" }, { href: "/devices", label: "Phone" }];
  return (
    <>
    <div className="bc-band" style={{ background: "var(--bar)" }}>
      <div className="wrap">
        <div className="bc-head">
          <div>
            <h1 className="bc-title">Autopilot</h1>
            <div className="bc-sub">{dayHeading()}</div>
          </div>
        </div>
        <nav aria-label="Teams" className="bc-tabs"><NavLinks className="bc-tab" links={teamTabs} /></nav>
        <nav aria-label="Site" className="tabs band-tabs"><NavLinks className="tab" links={pages} /></nav>
      </div>
    </div>
    <main className="wrap stack">
      <section className="stack-sm">
        <h2 className={`disp ${items.needsYou.length ? "bad" : "good"}`} style={{ fontSize: 34, lineHeight: 1.05 }}>{headline(items.needsYou.length)}</h2>
        <Strip />
      </section>
      <Flash sp={await searchParams} />
      <StopSwitch stop={stop} back="/" />
      <TodoList needsYou={items.needsYou} fyi={items.fyi} emptyText="Nothing is waiting on you in any league." back="/" />
      <section aria-labelledby="leagues" className="stack-sm">
        <h2 id="leagues" className="eyebrow">Your leagues</h2>
        {leagues.length === 0 ? <p className="empty">No leagues in the database yet: run Set up database (docs/SETUP.md §1).</p> : <LeagueCards leagues={leagues} waiting={waiting} />}
      </section>
    </main>
    </>
  );
}
