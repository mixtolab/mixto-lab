/** What opens over the page and closes when the focus leaves it. */
const BOX = "[role=dialog],[role=listbox],[role=menu]";

/**
 * Puts the focus there, for whoever goes on with the keyboard, unless a box that is open has it: what is
 * clicked may open its box and choose its widget at once, and taking the focus from it would close it. On
 * a fast computer the box opens last and nobody sees it.
 */
export function takeFocus(element: HTMLElement | null): void {
  const box = document.activeElement?.closest(BOX);
  if (!box || box.contains(element)) element?.focus({ preventScroll: true });
}
