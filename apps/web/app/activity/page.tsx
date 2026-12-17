import { ActivityTable } from "@/components/ActivityTable";
import { parseBefore } from "@/lib/paging";

export const dynamic = "force-dynamic";

/** Every league's moves; each league's own list is on its Activity tab. */
export default async function Activity({ searchParams }: { searchParams: Promise<{ before?: string | string[] }> }) {
  const before = parseBefore((await searchParams).before);
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Activity</h1>
      <ActivityTable before={before} />
    </main>
  );
}
