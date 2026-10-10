import { desc } from "drizzle-orm";
import { actions } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function Activity() {
  const rows = await db().select().from(actions).orderBy(desc(actions.createdAt)).limit(100);
  return (
    <div>
      <h1>Activity</h1>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
        <thead><tr><th align="left">When</th><th align="left">Period</th><th align="left">Type</th><th align="left">Status</th><th align="left">Summary</th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id} style={{ borderTop: "1px solid #2a2d35" }}>
              <td>{a.createdAt.toISOString().slice(0, 16).replace("T", " ")}</td><td>{a.periodKey}</td><td>{a.type}</td><td>{a.status}</td><td>{(a.explanation as { summary?: string } | null)?.summary ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
