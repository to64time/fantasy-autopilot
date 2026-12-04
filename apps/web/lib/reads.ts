/**
 * "Read this team" / "Read from FODS" on the site: record the request, then start the worker's `hawks-read` with the
 * token a worker run stored (`task_tokens`: it may start that task and nothing else). The site never reads Fantrax or
 * FODS itself. Without a token, or when the start fails, the request waits for the Hawks executor's quarter-hour pass.
 */
import { type Db, type ReadKind, requestRead, validTaskToken } from "@fa/db";

const TRIGGER_API = "https://api.trigger.dev";
export const HAWKS_READ = "hawks-read";

export async function askRead(
  db: Db,
  input: { leagueId: string; kind: ReadKind; target?: string; label: string },
  deps: { fetch?: typeof fetch; apiUrl?: string; timeoutMs?: number; now?: Date } = {},
): Promise<{ ok: boolean; text: string }> {
  const { request, created } = await requestRead(db, { leagueId: input.leagueId, kind: input.kind, target: input.target, by: "kyle:site", now: deps.now });
  if (!created) return { ok: true, text: `Already reading ${input.label} (asked ${request.status === "running" ? "and started" : "a moment ago"}); this page shows it when it is done.` };
  const later = `Asked: the read of ${input.label} starts at the Hawks executor's next quarter-hour pass (9 AM to 7 PM Pacific).`;
  const token = await validTaskToken(db, HAWKS_READ, { now: deps.now });
  if (!token) return { ok: true, text: later };
  const api = (deps.apiUrl ?? process.env.TRIGGER_API_URL ?? TRIGGER_API).replace(/\/$/, "");
  try {
    const res = await (deps.fetch ?? fetch)(`${api}/api/v1/tasks/${HAWKS_READ}/trigger`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      // The key matches the executor pass's, so a later sweep never starts it twice. Trigger.dev delivers this payload
      // as the JSON string itself, not parsed (Oct 30 2026); the worker's `readRequestIdOf` parses it.
      body: JSON.stringify({ payload: JSON.stringify({ requestId: request.id }), options: { payloadType: "application/json", idempotencyKey: `read-${request.id}` } }),
      signal: AbortSignal.timeout(deps.timeoutMs ?? 5_000),
    });
    if (!res.ok) {
      console.error(`read: ${HAWKS_READ} answered ${res.status}`);
      return { ok: true, text: later };
    }
  } catch (e) {
    console.error(`read: starting ${HAWKS_READ} failed: ${(e as Error).message}`);
    return { ok: true, text: later };
  }
  return { ok: true, text: `Reading ${input.label} now; this page shows it ${input.kind === "league-refresh" ? "in five minutes or so" : "in a minute or two"}.` };
}
