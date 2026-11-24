/**
 * ntfy.sh push messages: title, body, up to three action buttons that POST straight back to us.
 * The topic name is a long random secret (anyone who knows it can read the alerts).
 */
export interface NtfyAction {
  label: string;
  url: string;
  /** "http" posts to our endpoint; "view" opens a page (e.g. the Yahoo roster). */
  kind: "http" | "view";
  clear?: boolean;
}

export interface NtfyMessage {
  topic: string;
  title: string;
  body: string;
  priority?: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
  actions?: NtfyAction[];
  /** Optional link opened when the notification itself is tapped. */
  click?: string;
}

/** The request ntfy expects (its JSON publishing format). */
export function ntfyRequest(server: string, m: NtfyMessage): { url: string; init: RequestInit } {
  if ((m.actions?.length ?? 0) > 3) throw new Error("ntfy allows at most 3 actions per message");
  const actions = (m.actions ?? []).map((a) =>
    a.kind === "http" ? { action: "http", label: a.label, url: a.url, method: "POST", clear: a.clear ?? true } : { action: "view", label: a.label, url: a.url, clear: a.clear ?? false },
  );
  const payload = { topic: m.topic, title: m.title, message: m.body, priority: m.priority ?? 3, tags: m.tags ?? [], actions, click: m.click };
  return { url: server.replace(/\/$/, ""), init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } };
}

/**
 * How long a push channel may take to answer (the app channel's web push has the same): a server that never answers
 * fails that channel instead of holding the job until its maxDuration (audit BUG-207).
 */
export const PUSH_TIMEOUT_MS = 10_000;

export async function sendNtfy(server: string, m: NtfyMessage, fetchFn: typeof fetch = fetch, timeoutMs: number = PUSH_TIMEOUT_MS): Promise<void> {
  const { url, init } = ntfyRequest(server, m);
  const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`ntfy ${res.status}: ${await res.text()}`);
}
