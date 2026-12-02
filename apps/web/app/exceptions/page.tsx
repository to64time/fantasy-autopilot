import { desc, eq } from "drizzle-orm";
import { NEVER_BLOCKS, exceptions } from "@fa/db";
import { Flash } from "@/components/Flash";
import { actUrl } from "@/lib/act";
import { allLeagues } from "@/lib/data";
import { db } from "@/lib/db";
import { when } from "@/lib/format";
import { exceptionTitle } from "@/lib/todo";

export const dynamic = "force-dynamic";

export default async function Exceptions({ searchParams }: { searchParams: Promise<{ flash?: string; tone?: string }> }) {
  const rows = await db().select().from(exceptions).where(eq(exceptions.status, "open")).orderBy(desc(exceptions.createdAt));
  const names = new Map((await allLeagues()).map((l) => [l.id, l.name]));
  return (
    <main className="wrap stack">
      <div>
        <h1 className="disp" style={{ fontSize: 34 }}>Exceptions</h1>
        <p className="muted" style={{ marginTop: 4 }}>A blocking exception stops its league&apos;s moves until you resolve it; a notice (a missed job, a failed push or read) only tells you and holds nothing.</p>
      </div>
      <Flash sp={await searchParams} />
      {rows.length === 0 ? <p className="empty">Nothing is open.</p> : (
        <ul className="cards-list">
          {rows.map((e) => (
            <li key={e.id} className="card stack-sm">
              <div className="ctx muted" style={{ fontSize: 13, fontWeight: 600 }}>{e.leagueId ? (names.get(e.leagueId) ?? e.leagueId) : "All leagues"} · {e.blocks !== false && !NEVER_BLOCKS.has(e.kind) ? "blocking" : "notice"} · {e.kind} · {when(e.createdAt)}</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{exceptionTitle(e.kind)}</div>
              <p className="ink2" style={{ overflowWrap: "anywhere" }}>{e.message}</p>
              {e.blocks ? <p className="notes mono">Blocks: {JSON.stringify(e.blocks)}</p> : null}
              <form action={actUrl("resolveExceptionFromSite")} method="post" className="row">
                <input type="hidden" name="id" value={e.id} />
                <input type="hidden" name="back" value="/exceptions" />
                <button className="btn go" name="how" value="resolve">Resolved</button>
                <button className="btn" name="how" value="override">Override (proceed anyway)</button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
