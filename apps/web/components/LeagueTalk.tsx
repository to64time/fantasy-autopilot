import type { LeagueIdea } from "@fa/planner/nba-league";
import { offerPath } from "@fa/planner/nba-trade-offers";
import { when } from "@/lib/format";
import { type IdeaTalk, KIND_LABEL, type LeagueTalk as Talk, NEED_LABEL, type TalkPost, dealText, ideaForPost, saysText, talkPosts, talkTeamsOrdered } from "@/lib/league-talk";
import { actUrl } from "@/lib/act";
import { siteDay } from "@/lib/site-time";

const CHATTY: ReadonlyArray<TalkPost["kind"]> = ["trade-block", "dm", "agent", "deal", "g-league-move", "news", "transaction", "announcement", "general", "other"];

/**
 * League talk (Kyle, Oct 28 2026; League Intelligence): what the other owners say on the league's Slack, read every
 * hour with Kyle's own token: per team what they are shopping and asking for, then the posts themselves, each with a
 * thumbs-up that drafts the Slack reply for the best open idea with that team (Operations; Kyle sends it).
 */
export function LeagueTalk({ talk, at, league, myTeamId, team, openIdeas, liked }: { talk: Talk; at: Date; league: string; myTeamId: string | undefined; team?: string; openIdeas: ReadonlyArray<LeagueIdea & { talk?: IdeaTalk }>; liked: ReadonlySet<string> }) {
  const teams = talkTeamsOrdered(talk, myTeamId).filter((t) => (team ? t.teamId === team : true));
  const heard = teams.filter((t) => t.posts > 0 || t.deals.length > 0);
  const posts = talkPosts(talk, { team, kinds: CHATTY });
  // A post that offers Kyle a trade links its Trades page (Kyle, Nov 25 2026).
  const offerOf = new Map((talk.offers ?? []).map((o) => [o.id, o]));
  const channels = talk.channels.map((c) => (c.kind === "dm" ? "DMs" : c.kind === "group-dm" ? "group DMs" : `#${c.name ?? c.id}`));
  return (
    <section className="card stack-sm" id="talk" aria-labelledby="talk-h">
      <h2 id="talk-h" className="eyebrow">League talk (League Intelligence)</h2>
      <p className="notes">
        Slack read {when(at)} Pacific: {talk.posts.length} posts in the last {talk.days} days ({[...new Set(channels)].join(", ") || "no conversations"}). Read with your own token; nothing is ever posted for you.
        {talk.unmatchedOwners.length ? ` Not matched to a team: ${talk.unmatchedOwners.map((u) => `${u.author} (${u.posts})`).join(", ")}; add them to leagues/hawks/slack.json by your word.` : ""}
      </p>
      {heard.length ? (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Team</th><th scope="col">Says</th><th scope="col">Deals</th><th scope="col" className="r">Posts</th><th scope="col">Last</th></tr></thead>
            <tbody>{heard.map((t) => (
              <tr key={t.teamId}>
                <td><a href={`/l/${league}/league?fteam=${t.teamId}#talk`}>{t.name}</a>{t.owners.length ? <div className="muted" style={{ fontSize: 13 }}>{t.owners.join(", ")}</div> : null}</td>
                <td>{saysText(t) || <span className="muted">–</span>}</td>
                <td>{t.deals.length ? <>{t.deals.slice(0, 3).map((d) => <div key={d.postId} style={{ fontSize: 13 }}>{siteDay(d.at)}: {dealText(d)}</div>)}{t.deals.length > 3 ? <div className="muted" style={{ fontSize: 13 }}><a href={`/l/${league}/league?fteam=${t.teamId}#talk`}>{t.deals.length - 3} more</a></div> : null}</> : <span className="muted">–</span>}</td>
                <td className="r">{t.posts}{t.dms ? <div className="muted" style={{ fontSize: 13 }}>{t.dms} DM</div> : null}</td>
                <td className="nw">{t.lastAt ? when(t.lastAt) : "–"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="empty">{team ? "Nothing from or about this team in the window." : "No owner has posted in the window."}</p>}
      {talk.agentPosts.length && !team ? <p className="notes">Agents&apos; posts ({talk.agentPosts.length}): the newest, {siteDay(talk.agentPosts[0]!.at)}: &quot;{talk.agentPosts[0]!.text.slice(0, 160)}&quot;{talk.agentPosts[0]!.permalink ? <> · <a href={talk.agentPosts[0]!.permalink}>open</a></> : null}</p> : null}
      <h3 className="eyebrow" style={{ fontSize: 13 }}>Posts{team ? " from this team" : ""}</h3>
      {posts.length === 0 ? <p className="empty">No posts in the window.</p> : (
        <ul className="stack-sm" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {posts.map((p) => {
            const idea = p.mine ? undefined : ideaForPost(p, openIdeas);
            const tags = [
              ...p.shopping.map((s) => `shopping ${s.name}`),
              ...p.wants.map((w) => `wants ${w.name} (${w.teamName})`),
              ...p.needs.map((n) => `needs ${NEED_LABEL[n]}`),
              ...p.offers.map((o) => `offers ${o}`),
              ...(p.openToAll ? ["listens on everyone"] : []),
            ];
            return (
              <li key={p.id} style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <span><span className="tag">{KIND_LABEL[p.kind]}{p.channel.name && p.kind !== "dm" ? ` · #${p.channel.name}` : ""}</span> <b>{p.mine ? "You" : p.teamName ?? p.author}</b>{p.kind === "dm" && p.withTeamName ? <span className="muted"> with {p.withTeamName}</span> : null}{!p.mine && p.teamName && p.author !== p.teamName ? <span className="muted"> ({p.author})</span> : null}</span>
                  <span className="muted nw">{when(p.at)}{p.permalink ? <> · <a className="tap" href={p.permalink}>open</a></> : null}</span>
                </div>
                <p style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>{p.text.length > 600 ? `${p.text.slice(0, 599)}…` : p.text}</p>
                {offerOf.get(p.id) ? <div style={{ fontSize: 14 }}><span className="tag warn">Trade offer</span> <a href={offerPath(offerOf.get(p.id)!, 0, league)}>See it on the Trades page: every version, the contracts, the grade</a>{offerOf.get(p.id)!.reply ? <span className="muted"> · you replied {when(offerOf.get(p.id)!.reply!.at)}</span> : null}</div> : null}
                {tags.length || p.unmatched.length ? <div style={{ fontSize: 13 }}>{tags.map((t) => <span key={t} className={`tag${t.startsWith("shopping") ? " good" : ""}`} style={{ marginRight: 6 }}>{t}</span>)}{p.unmatched.length ? <span className="muted">unmatched: {p.unmatched.join(", ")}</span> : null}</div> : null}
                {idea ? (
                  <div className="row" style={{ gap: 8, alignItems: "center", marginTop: 4, fontSize: 14 }}>
                    <span>Trade Desk: {idea.giveNames.join(" + ")} for {idea.getNames.join(" + ")} ({idea.mePerGame >= 0 ? "+" : ""}{idea.mePerGame.toFixed(2)} /g you, {idea.themPerGame >= 0 ? "+" : ""}{idea.themPerGame.toFixed(2)} them){idea.talk?.shopping.length ? <span className="tag good" style={{ marginLeft: 6 }}>they are shopping {idea.talk.shopping.join(", ")}</span> : null}</span>
                    <a href={`/l/${league}/trades?team=${idea.teamId}&give=${idea.give.join(",")}&get=${idea.get.join(",")}`}>Grade</a>
                    {liked.has(`${idea.teamId}|${[...idea.give].sort().join(",")}|${[...idea.get].sort().join(",")}`) ? <span className="muted">reply drafted</span> : (
                      <form action={actUrl("likeTalkPostAction")} method="post">
                        <input type="hidden" name="league" value={league} />
                        <input type="hidden" name="post" value={p.id} />
                        <input type="hidden" name="teamId" value={idea.teamId} />
                        <input type="hidden" name="give" value={idea.give.join(",")} />
                        <input type="hidden" name="get" value={idea.get.join(",")} />
                        {team ? <input type="hidden" name="fteam" value={team} /> : null}
                        <button className="btn go" type="submit" title="Draft the Slack reply (it goes on your to-do)" aria-label={`Like: draft a reply to ${p.teamName ?? p.author} with ${idea.giveNames.join(" + ")} for ${idea.getNames.join(" + ")}`}>👍</button>
                      </form>
                    )}
                  </div>
                ) : !p.mine && (p.kind === "trade-block" || p.kind === "dm") && (p.teamId || p.withTeamId) ? <div className="muted" style={{ fontSize: 13 }}>No open idea with them clears the bar tonight.</div> : null}
              </li>
            );
          })}
        </ul>
      )}
      <ul className="notes">
        <li>Deals come from the site&apos;s own feed first (#woj-bombs: trades, signings, extensions; #rostertransactions: call-ups, send-downs, two-way deals, IR), then from the agents&apos; finalized-deal posts, which tag the team&apos;s owner as often as they name the team (a signing the feed already lists is counted once), then from the owners&apos; own call-up posts.</li>
        <li>Read every hour, 6 AM-11 PM Pacific, with your own Slack token (every channel and your DMs with the other owners; the first read went back 90 days). A poster is matched to a team only when his Slack name holds the franchise name or exactly one nickname; a player only by full name, a unique last name that is not an everyday word, or a nickname listed in leagues/hawks/slack.json. Anything else is shown unmatched, never guessed.</li>
        <li>&quot;Shopping&quot; is a player on the poster&apos;s own roster named in his trade-block post or DM; &quot;needs&quot; a position asked for in a sentence that asks; &quot;offers&quot; picks, expiring money or young players in a sentence that offers. Ideas with a team shopping a player you would get come first above.</li>
        <li>👍 drafts the Slack reply for the best open idea with that team (and the WordPress post for when it is agreed) and puts &quot;send it&quot; on your to-do (Done / Skip). You send it. A push comes once per new post that names a player on your target list or a need one of your sells fills.</li>
      </ul>
    </section>
  );
}
