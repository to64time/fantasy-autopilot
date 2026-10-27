import { Flash } from "@/components/Flash";
import { LeagueCards } from "@/components/LeagueCards";
import { Strip } from "@/components/Strip";
import { TodoList } from "@/components/TodoList";
import { allLeagues, todo } from "@/lib/data";
import { dayHeading } from "@/lib/format";
import { headline } from "@/lib/todo";

export const dynamic = "force-dynamic";

/** Home (Kyle, Oct 22 2026: the to-do across leagues on top, the leagues below). */
export default async function Home({ searchParams }: { searchParams: Promise<{ flash?: string; tone?: string }> }) {
  const [leagues, items] = await Promise.all([allLeagues(), todo()]);
  const waiting = new Map<string, number>();
  for (const i of items.needsYou) if (i.leagueId) waiting.set(i.leagueId, (waiting.get(i.leagueId) ?? 0) + 1);
  return (
    <main className="wrap stack">
      <section className="row" style={{ justifyContent: "space-between", alignItems: "flex-end", gap: 16 }}>
        <div>
          <div className="eyebrow">{dayHeading()}</div>
          <h1 className="disp" style={{ fontSize: 40, lineHeight: 1.05, marginTop: 6 }}>{headline(items.needsYou.length)}</h1>
        </div>
        <Strip />
      </section>
      <Flash sp={await searchParams} />
      <TodoList needsYou={items.needsYou} fyi={items.fyi} emptyText="Nothing is waiting on you in any league." back="/" />
      <section aria-labelledby="leagues" className="stack-sm">
        <h2 id="leagues" className="eyebrow">Your leagues</h2>
        {leagues.length === 0 ? <p className="empty">No leagues in the database yet: run Set up database (docs/SETUP.md §1).</p> : <LeagueCards leagues={leagues} waiting={waiting} />}
      </section>
    </main>
  );
}
