import { type PushSubscription, listPushSubscriptions, waitingOnKyleCount } from "@fa/db";
import { AppBadge, EnablePush } from "@/components/EnablePush";
import { Flash } from "@/components/Flash";
import { actUrl } from "@/lib/act";
import { siteVapid } from "@/lib/vapid";
import { db } from "@/lib/db";
import { when } from "@/lib/format";
import { endpointHash } from "@/lib/push-endpoint";

export const dynamic = "force-dynamic";

/**
 * Phone notifications (notifications step 2, Kyle Nov 5 2026; docs/NOTIFICATIONS-APP.md): sign this phone up for the
 * app's own push, see every phone signed up and whether its last push arrived, send a test, turn one off.
 */
export default async function Devices({ searchParams }: { searchParams: Promise<{ flash?: string; tone?: string }> }) {
  let phones: PushSubscription[] | undefined;
  try {
    phones = await listPushSubscriptions(db());
  } catch {
    phones = undefined; // the table arrives with migration 0010 (Set up database)
  }
  const waiting = await waitingOnKyleCount(db()).catch(() => undefined);
  const active = phones?.filter((p) => !p.disabledAt) ?? [];
  return (
    <main className="wrap stack">
      <AppBadge count={waiting} />
      <div>
        <div className="crumb"><a href="/inbox">Inbox</a> / Phone notifications</div>
        <h1 className="disp" style={{ fontSize: 34, marginTop: 4 }}>Phone notifications</h1>
        <p className="muted" style={{ marginTop: 4 }}>The app&apos;s own notifications, beside Slack. Which ones ring is set per league in its Settings.</p>
      </div>
      <Flash sp={await searchParams} />
      <section className="card stack-sm" aria-labelledby="this">
        <h2 id="this" className="eyebrow">This phone</h2>
        <EnablePush vapidPublicKey={siteVapid()?.publicKey} activeHashes={phones ? active.map((p) => endpointHash(p.endpoint)) : undefined} />
        <p className="notes">On an iPhone the notification shows its title and text with no buttons; a tap opens the alert in the app, where Approve / Reject wait. Slack&apos;s message keeps its one-tap buttons.</p>
      </section>
      <section className="card stack-sm" aria-labelledby="phones">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 id="phones" className="eyebrow">Signed up · {active.length}</h2>
          {active.length ? (
            <form action={actUrl("sendTestPush")} method="post">
              <input type="hidden" name="back" value="/devices" />
              <button type="submit" className="btn">Send a test</button>
            </form>
          ) : null}
        </div>
        {phones === undefined ? (
          <p className="empty">Waiting for the database update: GitHub → Actions → Set up database (migration 0010).</p>
        ) : phones.length === 0 ? (
          <p className="empty">No phone yet.</p>
        ) : (
          <ul className="plain">
            {phones.map((p) => (
              <li key={p.id} className="row" style={{ justifyContent: "space-between", gap: 8, padding: "8px 0", borderTop: "1px solid var(--line-soft)" }}>
                <div className="stack-sm" style={{ gap: 2 }}>
                  <span style={{ fontWeight: 700 }}>{p.device}{p.disabledAt ? " (off)" : ""}</span>
                  <small className="muted">
                    {[`signed up ${when(p.createdAt)}`, p.lastOkAt ? `last push arrived ${when(p.lastOkAt)}` : "no push yet", p.lastError && p.lastErrorAt && (!p.lastOkAt || p.lastErrorAt > p.lastOkAt) ? `last error ${when(p.lastErrorAt)}: ${p.lastError}` : ""].filter(Boolean).join(" · ")}
                  </small>
                </div>
                {!p.disabledAt ? (
                  <form action={actUrl("turnOffDevice")} method="post">
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="back" value="/devices" />
                    <button type="submit" className="btn">Turn off</button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
