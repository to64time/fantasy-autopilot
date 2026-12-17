import type { ReactNode } from "react";

/**
 * A chip or a short text with the reason behind it, opened by a tap (audit U-02, Dec 17 2026: the reasons lived in
 * hover titles, which a phone cannot reach). Without a note it is just the children.
 */
export function Why({ children, note }: { children: ReactNode; note?: string | null }) {
  if (!note) return <>{children}</>;
  return (
    <details className="why">
      <summary>{children}</summary>
      <p>{note}</p>
    </details>
  );
}
