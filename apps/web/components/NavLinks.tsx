"use client";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { isCurrent } from "@/lib/league-tabs";

/** Links that mark the page you are on (aria-current), for the top bar and a league's tabs. */
export function NavLinks({ links, className, exact = [] }: { links: Array<{ href: string; label: string }>; className: string; exact?: string[] }) {
  const path = usePathname() ?? "/";
  // A league's tabs sit in a strip that scrolls sideways (the football team's seven; the Hawks' 17 are in groups since
  // Dec 21 2026, components/TabGroups.tsx), and every tab tap is a full page load, so the strip started at its left
  // again with the current tab off screen (audit U-04). Bring it into view, sideways only.
  const here = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    const a = here.current;
    const strip = a?.parentElement;
    if (!a || !strip || strip.scrollWidth <= strip.clientWidth) return;
    strip.scrollLeft = Math.max(0, a.offsetLeft - strip.offsetLeft - (strip.clientWidth - a.offsetWidth) / 2);
  }, [path]);
  const current = (href: string) => isCurrent(href, path, exact);
  return (
    <>
      {links.map((l) => (
        <a key={l.href} ref={current(l.href) ? here : undefined} className={className} href={l.href} aria-current={current(l.href) ? "page" : undefined}>
          {l.label}
        </a>
      ))}
    </>
  );
}
