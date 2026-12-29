/**
 * The gallery theme. The build takes it from the factory theme of `@mixto/core` and leaves it in
 * the package; the checks can hand another before the page loads.
 */
import type { ThemeTokens } from "@mixto/core";

declare const __FACTORY_THEME__: ThemeTokens;

declare global {
  interface Window {
    __MIXTO_THEME__?: ThemeTokens;
  }
}

export function galleryTheme(): ThemeTokens {
  return window.__MIXTO_THEME__ ?? __FACTORY_THEME__;
}
