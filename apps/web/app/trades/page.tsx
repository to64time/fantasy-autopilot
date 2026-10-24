import { redirect } from "next/navigation";

/** The old Trades page now lives under its league (Oct 22 2026); a graded-offer link keeps its query. */
export default async function Trades({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) q.append(k, x);
  const s = q.toString();
  redirect(`/l/hypeseason/trades${s ? `?${s}` : ""}`);
}
