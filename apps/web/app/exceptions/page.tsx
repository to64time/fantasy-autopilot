import { desc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { exceptions, resolveException } from "@fa/db";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

async function resolve(formData: FormData) {
  "use server";
  const id = String(formData.get("id"));
  const how = String(formData.get("how")) === "override" ? "overridden" : "resolved";
  await resolveException(db(), id, `${how} by Kyle on the site`, how);
  revalidatePath("/exceptions");
}

export default async function Exceptions() {
  const rows = await db().select().from(exceptions).where(eq(exceptions.status, "open")).orderBy(desc(exceptions.createdAt));
  return (
    <div>
      <h1>Exceptions</h1>
      {rows.length === 0 ? <p>Nothing is blocked.</p> : null}
      {rows.map((e) => (
        <div key={e.id} style={{ border: "1px solid #2a2d35", padding: 12, marginBottom: 12 }}>
          <div><b>{e.kind}</b> · {e.leagueId ?? "global"} · {e.createdAt.toISOString().slice(0, 16).replace("T", " ")}</div>
          <div style={{ margin: "8px 0" }}>{e.message}</div>
          {e.blocks ? <div style={{ color: "#999", fontSize: 13 }}>Blocks: {JSON.stringify(e.blocks)}</div> : null}
          <form action={resolve} style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <input type="hidden" name="id" value={e.id} />
            <button name="how" value="resolve">Resolved</button>
            <button name="how" value="override">Override (proceed anyway)</button>
          </form>
        </div>
      ))}
    </div>
  );
}
