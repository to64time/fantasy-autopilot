import { latestSnapshot } from "@/lib/data";
import { when } from "@/lib/format";

/**
 * Gwinnett's pitching week on the site's Lineup tab (Kyle, Dec 16 2026: "lets do all of them. take your time and build
 * them correct"; docs/BASEBALL-PITCHING.md): the newest morning run's plan (`gwinnett-pitching` snapshot): each day's
 * starts and where they go, the matchup periods, the two-start pitchers and the free-agent starters worth a bid.
 * Read only: nothing here moves a player. Structural types: the site loads no planner code.
 */
interface Start {
  id: string;
  name: string;
  prob: number;
  announced: boolean;
  opponentAbbr: string;
  home: boolean;
  base: number;
  adj: number;
  value: number;
  note: string;
  slot: "SP" | "RP" | "BENCH";
}
interface Snap {
  date: string;
  readAt: string;
  week: {
    days: Array<{ date: string; period: string; starts: Start[]; expected: number; emptySp: number; benched: number }>;
    periods: Array<{ label: string; dates: string[]; expected: number; starts: number; emptySp: number; benched: number }>;
    starters: Array<{ id: string; name: string; starts: number; dates: string[]; notes: string[] }>;
    spCap: number;
    rpCap: number;
    arm: string;
    notes: string[];
  };
  streamers: Array<{ name: string; starts: Array<{ date: string; note: string; value: number; prob: number; announced: boolean }>; weekGain: number; season: { gain: number; replaces?: { name: string }; why: string } }>;
  source: { matchups: string; arm: string; rates: string; splits: boolean; games: number };
  notes: string[];
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const day = (d: string) => `${DOW[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const pct = (p: number) => `${Math.round(p * 100)}%`;

export async function GwinnettPitching({ leagueId }: { leagueId: string }) {
  const snap = await latestSnapshot<Snap>(leagueId, "gwinnett-pitching");
  const s = snap?.payload;
  if (!s) {
    return (
      <section className="card stack-sm">
        <h2 className="eyebrow">Pitching week</h2>
        <p>No pitching plan yet. Each season morning the lineup run lays out the next 8 days: every Gwinnett start (MLB&apos;s probables, then each rotation carried forward), which SP and RP slots they fill, the two-start pitchers and the free-agent starters worth a bid. The push comes on pickup days (Mondays).</p>
      </section>
    );
  }
  const two = s.week.starters.filter((x) => x.starts >= 2);
  const total = s.week.days.reduce((t, d) => t + d.starts.reduce((u, x) => u + x.prob, 0), 0);
  return (
    <section className="stack-sm" aria-labelledby="gw-pitching">
      <h2 id="gw-pitching" className="sec-h">Pitching week · from {day(s.date)}</h2>
      <p className="notes">
        About {total.toFixed(1)} starts for {s.week.days.length * s.week.spCap} SP slots ({s.week.spCap} SP and {s.week.rpCap} RP a day). {s.week.arm === "none" ? "Starts valued at each pitcher's own points per start." : `Starts valued with the matchup term (${s.week.arm}: opponent against his hand, park, home or away).`} Morning run, {when(snap!.fetchedAt)}.
      </p>
      <ul className="prows">
        {s.week.days.map((d) => (
          <li key={d.date} className={`prow ${d.starts.length ? "" : "dim"}`}>
            <span className="slot">{day(d.date).split(" ")[0]}</span>
            <span className="who">
              <b>{d.starts.length ? d.starts.map((x) => `${x.name}${x.announced ? "" : "?"}`).join(", ") : "No start"}</b>
              <span>
                {d.period} · {day(d.date).split(" ")[1]}
                {d.starts.map((x) => ` · ${x.name.split(" ").slice(-1)[0]} ${x.note}${x.announced ? "" : ` (projected, ${pct(x.prob)})`}${x.slot === "BENCH" ? ", on the bench" : x.slot === "RP" ? ", in an RP slot" : ""}`).join("")}
                {d.emptySp >= 0.5 ? ` · SP slots empty: ${d.emptySp.toFixed(1)}` : ""}
              </span>
            </span>
            <span className="proj">{d.expected.toFixed(1)}</span>
          </li>
        ))}
      </ul>
      {two.length ? <p className="notes">Two starts: {two.map((x) => `${x.name} (${x.dates.map(day).join(", ")})`).join("; ")}.</p> : null}
      {s.streamers.length ? (
        <>
          <h3 className="eyebrow">Free-agent starters</h3>
          <ul className="prows">
            {s.streamers.map((f) => (
              <li key={f.name} className={`prow ${f.season.gain > 0 ? "" : "dim"}`}>
                <span className="slot">FA</span>
                <span className="who">
                  <b>{f.name}</b>
                  <span>
                    {f.season.why}
                    {f.season.replaces ? ` · in place of ${f.season.replaces.name}` : ""}
                    {f.starts.length ? ` · ${f.starts.map((x) => `${day(x.date)} ${x.note}${x.announced ? "" : "?"}`).join(", ")}` : " · no start in the window after a bid could win"}
                  </span>
                </span>
                <span className="proj">{f.season.gain > 0 ? `+${f.season.gain.toFixed(0)}` : f.season.gain.toFixed(0)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {[...s.week.notes, ...s.notes.filter((n) => !s.week.notes.includes(n))].length ? (
        <ul className="notes">{[...new Set([...s.week.notes, ...s.notes])].map((n) => <li key={n}>{n}</li>)}</ul>
      ) : null}
      <p className="notes">A day&apos;s number is the expected points of the pitcher slots over which starts happen. A free agent&apos;s number is what he adds to Gwinnett&apos;s slots over the rest of the season (a one-year deal, his first start no sooner than 3 days after the bid: a 48-hour auction, then the commissioner adds him). A bid still waits for your Approve on the To-do.</p>
    </section>
  );
}
