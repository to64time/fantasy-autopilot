import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { SESSION_COOKIE, sessionValueFor } from "@/lib/auth";
import { safeNext } from "@/lib/session";

async function signIn(formData: FormData) {
  "use server";
  const value = sessionValueFor(String(formData.get("secret") ?? ""));
  if (!value) redirect("/login?error=1");
  (await cookies()).set(SESSION_COOKIE, value, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 90 });
  redirect(safeNext(String(formData.get("next") ?? "")));
}

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const sp = await searchParams;
  return (
    <form action={signIn} style={{ display: "grid", gap: 12, maxWidth: 360 }}>
      <h1>Sign in</h1>
      {sp.error && <p style={{ color: "#f66" }}>That secret did not match.</p>}
      <input type="hidden" name="next" value={sp.next ?? "/"} />
      <input name="secret" type="password" placeholder="Site secret" autoFocus style={{ padding: 10, fontSize: 16 }} />
      <button type="submit" style={{ padding: 10, fontSize: 16 }}>Enter</button>
    </form>
  );
}
