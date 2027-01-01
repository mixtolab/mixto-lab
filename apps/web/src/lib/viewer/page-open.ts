/**
 * When an opening of a page is noted, and with what time (ADR 0401). Once per page on screen: as soon
 * as its data have arrived, or on leaving before that. A tab opened behind is not an opening until it
 * is looked at.
 */
export interface PageOpenNote {
  /** The data of all the widgets arrived. `waited` is false when there were none to wait for. */
  ready(waited: boolean): void;
  /** The page is now in sight, or stopped being so. */
  visible(now: boolean): void;
  /** The page goes away. */
  leave(): void;
}

export function pageOpenNote(options: {
  visible: boolean;
  now: () => number;
  send: (readyMs: number | null) => void;
}): PageOpenNote {
  const { now, send } = options;
  const start = now();
  // Whoever opened it behind did not wait for what loaded meanwhile: there is no time to tell.
  let seen = options.visible;
  let sent = false;
  const note = (readyMs: number | null) => {
    if (sent || !seen) return;
    sent = true;
    send(readyMs);
  };
  return {
    ready: (waited) => note(waited ? Math.max(0, Math.round(now() - start)) : null),
    visible(visible) {
      if (visible) seen = true;
      // On a phone, being hidden may be the last thing a page hears.
      note(null);
    },
    leave: () => note(null),
  };
}
