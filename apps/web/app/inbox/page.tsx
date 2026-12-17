import { Inbox } from "@/components/Inbox";

export const dynamic = "force-dynamic";

/** The inbox, every league (Kyle, Nov 5 2026: "one inbox but also want different tabs per league"). */
export default async function InboxAll({ searchParams }: { searchParams: Promise<{ flash?: string; tone?: string; before?: string | string[] }> }) {
  return <Inbox sp={await searchParams} />;
}
