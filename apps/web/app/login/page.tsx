import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_COOKIE, sessionValueFor } from "@/lib/auth";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";
import { noteFailedSignIn } from "@/lib/login-guard";
import { SESSION_COOKIE_OPTIONS, safeNext, sitePath } from "@/lib/session";
import { LOST_TAP_TEXT, bouncedAct, loginUrl } from "@/lib/sign-in";
import { recordBouncedTap } from "@/lib/taps";

async function signIn(formData: FormData) {
  "use server";
  const next = safeNext(String(formData.get("next") ?? ""));
  const lostTap = formData.get("tap") === "1";
  const value = sessionValueFor(String(formData.get("secret") ?? ""));
  // A wrong password keeps where you were going. It answers a second late, leaves a row on the tap trail and, after
  // several in an hour, a warning for Kyle (audit S-10; lib/login-guard.ts).
  if (!value) {
    await noteFailedSignIn(db);
    redirect(`${loginUrl(next, lostTap)}&error=1`);
  }
  (await cookies()).set(SESSION_COOKIE, value, SESSION_COOKIE_OPTIONS);
  // A button's post that was turned away for the sign-in was not made (audit S-08): the page he lands on says so.
  // The flash replaces that page's own query; a path only, so nothing is lost but a filter.
  if (lostTap) redirect(withFlash(sitePath(next)?.pathname ?? "/", "bad", LOST_TAP_TEXT));
  redirect(next);
}

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; tap?: string; act?: string }> }) {
  const sp = await searchParams;
  const lostTap = sp.tap === "1";
  // The turned-away post leaves its row on the tap trail here (audit S-08): the proxy holds no database. Not after a
  // wrong password, which comes back to this page for the same tap.
  if (lostTap && !sp.error) await recordBouncedTap({ name: bouncedAct(sp.act), back: safeNext(sp.next) });
  return (
    <main className="wrap">
      <form action={signIn} className="card stack-sm" style={{ maxWidth: 400, margin: "24px auto" }}>
        <h1 className="disp" style={{ fontSize: 28 }}>Sign in</h1>
        {lostTap && <p className="flash bad" role="alert">You were signed out, so the button you just tapped was not recorded. Sign in, then tap it again.</p>}
        {sp.error && <p className="flash bad" role="alert">That password did not match.</p>}
        {/* Only a path on this site is carried forward (audit BUG-011); signIn checks it again. */}
        <input type="hidden" name="next" value={safeNext(sp.next)} />
        {lostTap && <input type="hidden" name="tap" value="1" />}
        <label className="field">Site password<input name="secret" type="password" autoComplete="current-password" autoFocus required /></label>
        <button type="submit" className="btn go">Sign in</button>
      </form>
    </main>
  );
}
