import { type InboxItem, unreadNoticeCounts, waitingOnKyleCount } from "@fa/db";
import { AppBadge } from "@/components/EnablePush";
import { Flash } from "@/components/Flash";
import { NavLinks } from "@/components/NavLinks";
import { TodoList } from "@/components/TodoList";
import { actUrl } from "@/lib/act";
import { allLeagues, todo } from "@/lib/data";
import { db } from "@/lib/db";
import { when } from "@/lib/format";
import { tabLabel, tabOrder, teamLabel } from "@/lib/today";
import { deliveryText, groupLabel, groupTone, inboxPage, moveStateText, noticeHref } from "@/lib/inbox";
import { INBOX_PAGE, pageOf, parseBefore } from "@/lib/paging";

/**
 * The inbox (Kyle, Nov 5 2026; docs/NOTIFICATIONS-APP.md): every push the system made, newest first, under what still
 * waits on Kyle; an All tab and one per league. A row opens its page through `/n/<id>`, which marks it read.
 */
export async function Inbox({ leagueId, sp }: { leagueId?: string; sp: { flash?: string; tone?: string; before?: string | string[] } }) {
  const leagues = await allLeagues();
  const names = new Map(leagues.map((l) => [l.id, teamLabel(l.name)]));
  const here = leagueId ? `/inbox/${encodeURIComponent(leagueId)}` : "/inbox";
  // 50 alerts a page, "Older" for the ones before (audit U-05: the newest 200 rendered on every open, with no way to
  // anything older and a count that read as the total).
  const before = parseBefore(sp.before);
  let rows: InboxItem[] | undefined;
  let older: string | undefined;
  let unread = new Map<string | null, number>();
  try {
    const [read, counts] = await Promise.all([inboxPage(db(), { leagueId, before, limit: INBOX_PAGE + 1 }), unreadNoticeCounts(db())]);
    ({ rows, older } = pageOf(read, INBOX_PAGE, here));
    unread = counts;
  } catch {
    rows = undefined; // the table arrives with migration 0009 (Set up database)
  }
  // The team tabs' INBOX count is every league's, as on Home and the team pages (audit BUG-231); both lists come from
  // one read (`todo` reads once per request). The icon's number is everything that waits on Kyle, the same count the
  // pushes carry: a league's tab used to set it to that league's own count (audit BUG-149).
  const [items, everywhere, waiting] = await Promise.all([todo(leagueId), todo(), waitingOnKyleCount(db()).catch(() => undefined)]);
  const count = (n: number | undefined) => (n ? ` · ${n}` : "");
  const total = [...unread.values()].reduce((a, b) => a + b, 0);
  const tabs = [{ href: "/inbox", label: `All${count(total)}` }, ...tabOrder(leagues).map((l) => ({ href: `/inbox/${encodeURIComponent(l.id)}`, label: `${tabLabel(l.name)}${count(unread.get(l.id))}` }))];
  const teamTabs = [...tabOrder(leagues).map((l) => ({ href: `/app/${l.id}`, label: tabLabel(l.name).toUpperCase() })), { href: "/inbox", label: everywhere.needsYou.length ? `INBOX · ${everywhere.needsYou.length}` : "INBOX" }];
  const now = new Date();
  return (
    <>
    <div className="bc-band" style={{ background: "var(--bar)" }}>
      <div className="wrap">
        <div className="bc-head">
          <div style={{ minWidth: 0 }}>
            <h1 className="bc-title">Inbox</h1>
            <div className="bc-sub">Every alert, what needs you on top · <a href="/devices" style={{ color: "#FFFFFF" }}>phone notifications</a></div>
          </div>
          <a className="bc-tab" href="/" aria-label="The whole site: home, activity, exceptions, system">MENU</a>
        </div>
        <nav aria-label="Teams" className="bc-tabs"><NavLinks className="bc-tab" links={teamTabs} /></nav>
        <nav aria-label="Inbox" className="tabs band-tabs"><NavLinks className="tab" links={tabs} exact={["/inbox"]} /></nav>
      </div>
    </div>
    <main className="wrap stack">
      <AppBadge count={waiting} />
      <Flash sp={sp} />
      <TodoList needsYou={items.needsYou} fyi={[]} emptyText={leagueId ? `Nothing in ${names.get(leagueId) ?? leagueId} is waiting on you.` : "Nothing is waiting on you in any league."} back={here} />
      <section aria-labelledby="all" className="stack-sm">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id="all" className="sec-h">{before ? `Before ${when(before, now)}` : "Earlier"}{rows ? ` · ${older || before ? `${rows.length} shown` : rows.length}` : ""}</h2>
          {(leagueId ? unread.get(leagueId) : total) ? (
            <form action={actUrl("markInboxRead")} method="post">
              {leagueId ? <input type="hidden" name="league" value={leagueId} /> : null}
              <input type="hidden" name="back" value={here} />
              <button type="submit" className="btn">Mark all read</button>
            </form>
          ) : null}
        </div>
        {rows === undefined ? (
          <p className="empty">The inbox starts once the database is updated: GitHub → Actions → Set up database (migration 0009).</p>
        ) : rows.length === 0 ? (
          <p className="empty">{before ? "No older alerts" : "No alerts yet"}{leagueId ? " for this league" : ""}.</p>
        ) : (
          <ul className="cards-list">
            {rows.map((n) => (
              <li key={n.id} id={`n-${n.id}`} className="card stack-sm">
                <div className="row" style={{ gap: 8 }}>
                  {!n.readAt ? <span className="dot warn" role="img" aria-label="unread" /> : null}
                  <span className={`tag ${groupTone(n.group)}`}>{groupLabel(n.group)}</span>
                  <small className="muted">{[!leagueId && n.leagueId ? (names.get(n.leagueId) ?? n.leagueId) : !n.leagueId ? "All leagues" : "", when(n.createdAt, now)].filter(Boolean).join(" · ")}</small>
                </div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>{n.title}</div>
                {n.body.length > 280 ? (
                  <details>
                    <summary className="ink2">{n.body.slice(0, 200)}…</summary>
                    <p className="ink2" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n.body}</p>
                  </details>
                ) : (
                  <p className="ink2" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n.body}</p>
                )}
                <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <small className="muted">{[deliveryText(n, now), n.action ? moveStateText(n.action.status) : ""].filter(Boolean).join(" · ")}</small>
                  <a className="btn" href={noticeHref(n.id)}>Open</a>
                </div>
              </li>
            ))}
          </ul>
        )}
        {older || before ? <p className="row" style={{ gap: 8 }}>{older ? <a className="btn" href={older}>Older alerts</a> : null}{before ? <a className="btn" href={here}>Newest alerts</a> : null}</p> : null}
      </section>
    </main>
    </>
  );
}
