import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_COOKIE, sessionValueFor } from "@/lib/auth";
import { safeNext } from "@/lib/session";

async function signIn(formData: FormData) {
  "use server";
  const value = sessionValueFor(String(formData.get("secret") ?? ""));
  // A wrong password keeps where you were going.
  if (!value) redirect(`/login?error=1&next=${encodeURIComponent(safeNext(String(formData.get("next") ?? "")))}`);
  (await cookies()).set(SESSION_COOKIE, value, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 90 });
  redirect(safeNext(String(formData.get("next") ?? "")));
}

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const sp = await searchParams;
  return (
    <main className="wrap">
      <form action={signIn} className="card stack-sm" style={{ maxWidth: 400, margin: "24px auto" }}>
        <h1 className="disp" style={{ fontSize: 28 }}>Sign in</h1>
        {sp.error && <p className="flash bad" role="alert">That password did not match.</p>}
        {/* Only a path on this site is carried forward (audit BUG-011); signIn checks it again. */}
        <input type="hidden" name="next" value={safeNext(sp.next)} />
        <label className="field">Site password<input name="secret" type="password" autoComplete="current-password" autoFocus required /></label>
        <button type="submit" className="btn go">Sign in</button>
      </form>
    </main>
  );
}
