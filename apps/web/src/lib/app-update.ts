/**
 * What the desktop app says about a newer version (ADR 0319): it leaves it in `window.mixtoUpdate` and
 * warns with an event. In a browser nobody writes there, and nothing is shown.
 */
export interface AppUpdate {
  readonly version: string;
  readonly current: string;
  /** How much of it has arrived, from 0 to 100; `null` when it is ready to be put in place. */
  readonly percent: number | null;
  readonly news: readonly { readonly title: string; readonly text: string }[];
}

declare global {
  interface Window {
    mixtoUpdate?: unknown;
  }
}

/** Going here asks the app to restart. It is all a page can ask of it. */
export const RESTART_APP = "mixto-app:restart";
const CHANGED = "mixto-update";
const MOST_NEWS = 4;

export function onAppUpdate(notify: () => void): () => void {
  window.addEventListener(CHANGED, notify);
  return () => window.removeEventListener(CHANGED, notify);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object";

/** Reads what the app left. The news come from outside the signature: what is not text is left out. */
export function readAppUpdate(said: unknown, locale: string): AppUpdate | null {
  if (!isObject(said)) return null;
  const { version, current, percent, news } = said;
  if (typeof version !== "string" || typeof current !== "string") return null;
  const inLanguage = isObject(news) && Object.hasOwn(news, locale) ? news[locale] : undefined;
  return {
    version,
    current,
    percent: typeof percent === "number" ? Math.min(100, Math.max(0, percent)) : null,
    news: (Array.isArray(inLanguage) ? inLanguage : [])
      .flatMap((one: unknown) =>
        isObject(one) && typeof one.title === "string" && typeof one.text === "string"
          ? [{ title: one.title, text: one.text }]
          : [],
      )
      .slice(0, MOST_NEWS),
  };
}
