import type { ReactNode } from "react";
import { NavLinks } from "@/components/NavLinks";
import { allLeagues, todo } from "@/lib/data";
import { dayHeading } from "@/lib/format";
import { tabLabel, tabOrder } from "@/lib/today";

export const dynamic = "force-dynamic";

/**
 * The app's frame (Kyle, Nov 21 2026: "a tab per team"; docs/NOTIFICATIONS-APP.md → Step 4): the day, then a tab per
 * league, the Hawks first, and the inbox with what waits on him. The home-screen icon opens here.
 */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const [leagues, items] = await Promise.all([allLeagues(), todo()]);
  const waiting = items.needsYou.length;
  const tabs = [...tabOrder(leagues).map((l) => ({ href: `/app/${l.id}`, label: tabLabel(l.name) })), { href: "/inbox", label: waiting ? `Inbox (${waiting})` : "Inbox" }];
  return (
    <>
      <div className="leaguehead">
        <div className="wrap">
          <div className="eyebrow">{dayHeading()}</div>
          <nav aria-label="Teams" className="tabs">
            <NavLinks className="tab" links={tabs} />
          </nav>
        </div>
      </div>
      <main className="wrap stack">{children}</main>
    </>
  );
}
