import { ActivityTable } from "@/components/ActivityTable";

export const dynamic = "force-dynamic";

/** Every league's moves; each league's own list is on its Activity tab. */
export default async function Activity() {
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Activity</h1>
      <ActivityTable />
    </main>
  );
}
