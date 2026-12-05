"use client";

import { useEffect } from "react";

/**
 * A button's answer lands on its section again (`#summer`, `#dpe`, `#offers`, `#refresh`, `#buyers`). The page streams
 * in behind "Loading…" (the league's loading.tsx), after the browser has looked for the section, so on Sat Dec 5 2026
 * Keep / Renounce on a cap hold reloaded the Cap tab at its top, a long scroll above the summer plan. Once the page is
 * here, this goes to the section the address names; it does nothing when there is none.
 */
export function ScrollToHash() {
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, []);
  return null;
}
