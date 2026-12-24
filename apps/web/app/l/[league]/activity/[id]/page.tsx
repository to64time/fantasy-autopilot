import { and, asc, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { actionEvents, actions, undoDoneUntil } from "@fa/db";
import { DecisionButtons, UndoDoneButton } from "@/components/DecisionButtons";
import { SlackMessageQuote } from "@/components/SlackMessageQuote";
import { Flash } from "@/components/Flash";
import { CLAIM_LABEL, claimStates } from "@/lib/claims";
import { allLeagues, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { ladderCheck } from "@/lib/decide";
import { actionLabel, actorLabel, periodLabel, platformRefText, statusLabel, when } from "@/lib/format";
import { moveGain, movePath, moveTitle, readableNote, slackMessageOf } from "@/lib/todo";

export const dynamic = "force-dynamic";

const TONE: Record<string, string> = { confirmed: "good", reported_done: "good", failed: "bad", awaiting_approval: "warn", alerted: "warn" };

/** One move's history: what it does, where it stands, and every ledger step with who took it and the note. */
export default async function MoveHistory({ params, searchParams }: { params: Promise<{ league: string; id: string }>; searchParams: Promise<{ flash?: string; tone?: string }> }) {
  const { league, id } = await params;
  const l = await leagueOr404(league);
  const [a] = await db().select().from(actions).where(and(eq(actions.id, id), eq(actions.leagueId, l.id)));
  if (!a) notFound();
  // Read together (audit P-08). Approve only where the ladder in force lets an executor run this type (audit BUG-012).
  const [events, leagueRows, canRun] = await Promise.all([db().select().from(actionEvents).where(eq(actionEvents.actionId, a.id)).orderBy(asc(actionEvents.at)), allLeagues(), ladderCheck(db(), [l.id])]);
  const claim = (await claimStates(db(), [a], events, leagueRows)).get(a.id);
  const status = claim ? CLAIM_LABEL[claim] : { text: statusLabel(a.status), tone: TONE[a.status] ?? "" };
  const gain = moveGain(a);
  const planText = (a.explanation as { text?: unknown } | null)?.text;
  // The words a message sends as Kyle, in full with who gets it (audit U-02); the plan's "why" stays below.
  const message = slackMessageOf(a);
  // Approve only where the ladder in force lets an executor run this type; Done / Skip otherwise (audit BUG-012).
  const executable = canRun(l.id, a.type);
  const now = new Date();
  return (
    <>
      <Flash sp={await searchParams} />
      <section className="card stack-sm">
        <div className="muted" style={{ fontSize: 13, fontWeight: 600 }}>{[periodLabel(a.periodKey), actionLabel(a.type), `recorded ${when(a.createdAt, now)}`].filter(Boolean).join(" · ")}</div>
        <div style={{ fontSize: 20, fontWeight: 700, overflowWrap: "anywhere" }}>{moveTitle(a)}</div>
        <div className="row">
          <span className={`tag ${status.tone}`}>{status.text}</span>
          {gain ? <span className="muted">{gain}</span> : null}
          {a.platformRef ? <span className="muted">checked on the platform: {platformRefText(a.platformRef)}</span> : null}
        </div>
        {message ? <SlackMessageQuote message={message} /> : null}
        <DecisionButtons actionId={a.id} status={a.status} type={a.type} executable={executable} back={movePath(a)} />
        {/* A Done Kyle tapped in the last 24 hours can be taken back (audit U-08). */}
        <UndoDoneButton actionId={a.id} until={undoDoneUntil(a, events, now)} back={movePath(a)} />
        {typeof planText === "string" ? <pre className="notes" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{planText}</pre> : null}
      </section>
      <section className="card tight" aria-labelledby="steps">
        <h2 id="steps" className="eyebrow" style={{ padding: "0 8px" }}>Every step · {events.length}</h2>
        <div className="scroll">
          <table className="rtable" style={{ fontSize: 14 }}>
            <thead>
              <tr><th scope="col">When</th><th scope="col">Step</th><th scope="col">By</th><th scope="col">Note</th></tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="nw" data-label="When">{when(e.at, now)}</td>
                  <td data-label="Step">{e.fromStatus === null ? `recorded: ${statusLabel(e.toStatus)}` : e.fromStatus === e.toStatus ? `note (still ${statusLabel(e.toStatus)})` : `${statusLabel(e.fromStatus)} → ${statusLabel(e.toStatus)}`}</td>
                  <td data-label="By">{actorLabel(e.actor)}</td>
                  <td className="wrap-text">{e.note ? (readableNote(e.note, 600) === e.note ? e.note : <details className="why"><summary>{readableNote(e.note, 600)}</summary><p>{e.note}</p></details>) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <p className="notes"><a href={`/l/${l.id}/activity`}>All of {l.name}&apos;s moves</a></p>
    </>
  );
}
