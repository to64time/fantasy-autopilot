import { actUrl } from "@/lib/act";
import { when } from "@/lib/format";

/**
 * The autopilot's kill switch on the home page and the Autopilot page: one tap stops every league and every move (a
 * global pause); while it is on, the card says since when and offers Resume.
 */
export function StopSwitch({ stop, back }: { stop?: { reason: string; createdAt: Date }; back: string }) {
  return (
    <section className="card stack-sm" aria-labelledby="stop">
      <h2 id="stop" className="eyebrow">Autopilot</h2>
      {stop ? (
        <>
          <p><span className="tag bad">Stopped</span> {when(stop.createdAt, new Date())}: nothing runs in any league; decisions are still logged.</p>
          <form action={actUrl("resumeAutopilot")} method="post"><input type="hidden" name="back" value={back} /><button type="submit" className="btn go">Resume</button></form>
        </>
      ) : (
        <>
          <p>Running within its tiers. <a href="/autopilot">What it may do, and every decision</a>.</p>
          <form action={actUrl("stopAutopilot")} method="post"><input type="hidden" name="back" value={back} /><button type="submit" className="btn">Stop everything</button></form>
        </>
      )}
    </section>
  );
}
