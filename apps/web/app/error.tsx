"use client"; // Next's error boundaries are client components.

/**
 * A page that failed to load (audit BUG-162: one bad snapshot used to blank the home-screen app with a 500). The header
 * and its links stay (the root layout is outside this boundary); Try again re-renders the page. The server's message
 * never reaches the browser in production, only its digest, which matches the Vercel log.
 */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  return (
    <main className="wrap stack-sm">
      <h1 className="disp" style={{ fontSize: 34 }}>This page did not load</h1>
      <p className="ink2">Something on it could not be read. The other pages still work. <a href="/">Back to Home</a>.</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => retry()}>Try again</button>
      </div>
      {digest ? <p className="notes">Reference {digest} (in the site&apos;s log).</p> : null}
    </main>
  );
}
