"use client";
import { useId, useState } from "react";
import { usePathname } from "next/navigation";
import { type TabGroup, groupOf, isCurrent } from "@/lib/league-tabs";

/**
 * A league's tabs in groups (audit U-04): a row of the groups that always fits a phone's width, and under it the pages
 * of one group. A group's button only shows its pages (no page load); a page's link opens it. The group of the page you
 * are on is open when a page loads, so its pages are there before the script runs.
 */
export function TabGroups({ groups, exact = [], label }: { groups: TabGroup[]; exact?: string[]; label: string }) {
  const path = usePathname() ?? "/";
  const here = groupOf(groups, path, exact);
  // The group picked on this page; a new page opens its own group again.
  const [picked, setPicked] = useState<{ path: string; group: number } | null>(null);
  const open = picked?.path === path ? picked.group : Math.max(0, here);
  const pagesId = useId();
  const g = groups[open];
  return (
    <nav aria-label={label} className="tgroups">
      <div className="tg-row" style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(0, 1fr))` }}>
        {groups.map((x, i) => (
          <button
            key={x.label}
            type="button"
            className="tg-group"
            aria-expanded={i === open}
            aria-controls={pagesId}
            aria-current={i === here ? "true" : undefined}
            onClick={() => setPicked({ path, group: i })}
          >
            {x.label}
          </button>
        ))}
      </div>
      {g ? (
        <div id={pagesId} className="tg-pages" role="group" aria-label={`${g.label} pages`}>
          {g.links.map((l) => (
            <a key={l.href} className="bc-tab" href={l.href} aria-current={isCurrent(l.href, path, exact) ? "page" : undefined}>
              {l.label}
            </a>
          ))}
        </div>
      ) : null}
    </nav>
  );
}
