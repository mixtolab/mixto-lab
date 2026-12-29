/**
 * Know whether a click on a link takes the person out of the screen they are on, within the same
 * tab. The editor uses it to ask before losing unsaved changes: the browser's own notice only fires
 * on closing or reloading, not on changing screens inside the app.
 */
export interface ClickInfo {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface LinkInfo {
  href: string;
  /** The `target` attribute of the link; empty if it has none. */
  target: string;
  /** The link downloads a file instead of opening a screen. */
  download: boolean;
}

export function leavesPage(click: ClickInfo, link: LinkInfo, currentHref: string): boolean {
  if (click.defaultPrevented || click.button !== 0) return false;
  // With one of these keys the browser opens another tab or window: this screen stays.
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (link.download || (link.target !== "" && link.target !== "_self")) return false;
  let to: URL;
  let from: URL;
  try {
    from = new URL(currentHref);
    to = new URL(link.href, from);
  } catch {
    return false;
  }
  // Going out to another site reloads the whole page: the browser warns about that.
  if (to.origin !== from.origin) return false;
  return to.pathname !== from.pathname || to.search !== from.search;
}
