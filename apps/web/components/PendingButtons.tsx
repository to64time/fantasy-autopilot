"use client";

import { useEffect } from "react";
import { PENDING_RESET_MS, isActForm, markPending } from "@/lib/pending";

/**
 * Mounted once in the root layout: every button form on the site (DecisionButtons, the to-do's Clear, StopSwitch,
 * ReadButton, the thumbs, Settings) gets a pending state on its tap (lib/pending.ts), with no change to any form.
 */
export function PendingButtons() {
  useEffect(() => {
    let undo: Array<() => void> = [];
    const reset = () => {
      undo.forEach((u) => u());
      undo = [];
    };
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target;
      if (!(form instanceof HTMLFormElement) || !isActForm(form.getAttribute("action"), form.getAttribute("method"))) return;
      const tapped = e.submitter instanceof HTMLButtonElement ? e.submitter : undefined;
      // After this event the browser builds the post with the tapped button's name and value; only then turn them off.
      setTimeout(() => {
        if (e.defaultPrevented) return;
        const buttons = [...form.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.type === "submit");
        undo.push(
          markPending(buttons, tapped, (b) => {
            const children = [...b.childNodes];
            return () => b.replaceChildren(...children);
          }),
        );
        setTimeout(reset, PENDING_RESET_MS);
      }, 0);
    };
    document.addEventListener("submit", onSubmit);
    // Back from the next page (Safari keeps this one as it was): the buttons work again.
    window.addEventListener("pageshow", reset);
    return () => {
      document.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", reset);
    };
  }, []);
  return null;
}
