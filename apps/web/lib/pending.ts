/**
 * The pending state of a button that was just tapped (audit U-01, Dec 17 2026). An app opened from the iPhone's Home
 * Screen has no address or progress bar, so after a tap on Approve or Stop nothing changed until the next page came,
 * seconds later on a cold function, and a second tap sent the post again. The form's submit buttons are turned off and
 * the tapped one reads "Working…". What is posted does not change: the form is still a plain post to
 * `/api/act/<name>`, and the buttons are turned off only after the browser has built the post (a disabled button's
 * name and value are left out of one). Without JavaScript nothing here runs and the form posts as before. The logic is
 * here, without the DOM's types, so it is tested; `components/PendingButtons.tsx` wires it to the page.
 */
export const PENDING_TEXT = "Working…";
/** If no page came back after this long (the network dropped), the buttons work again. */
export const PENDING_RESET_MS = 20_000;

/** Only the site's own button posts: never the sign-in form (a server action React re-renders in place) or a filter. */
export function isActForm(action: string | null | undefined, method: string | null | undefined): boolean {
  return (method ?? "").toLowerCase() === "post" && /^\/api\/act\/[A-Za-z]+$/.test(action ?? "");
}

export interface ButtonLike {
  disabled: boolean;
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Turn the form's submit buttons off and mark the tapped one; returns how to put them back. */
export function markPending<B extends ButtonLike>(buttons: readonly B[], tapped: B | undefined, keep: (b: B) => () => void): () => void {
  const undo: Array<() => void> = [];
  for (const b of buttons) {
    if (b.disabled) continue; // one the page had already turned off stays as it is
    b.disabled = true;
    undo.push(() => void (b.disabled = false));
    if (b === tapped) {
      const restore = keep(b);
      b.textContent = PENDING_TEXT;
      b.setAttribute("aria-busy", "true");
      undo.push(() => {
        restore();
        b.removeAttribute("aria-busy");
      });
    }
  }
  return () => undo.forEach((u) => u());
}
