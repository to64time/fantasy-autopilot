"use client";
import { usePathname } from "next/navigation";

/** Links that mark the page you are on (aria-current), for the top bar and a league's tabs. */
export function NavLinks({ links, className, exact = [] }: { links: Array<{ href: string; label: string }>; className: string; exact?: string[] }) {
  const path = usePathname() ?? "/";
  const current = (href: string) => (href === "/" || exact.includes(href) ? path === href : path === href || path.startsWith(`${href}/`));
  return (
    <>
      {links.map((l) => (
        <a key={l.href} className={className} href={l.href} aria-current={current(l.href) ? "page" : undefined}>
          {l.label}
        </a>
      ))}
    </>
  );
}
