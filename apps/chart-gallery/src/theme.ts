/**
 * El tema de la galería. La construcción lo toma del tema de fábrica de `@mixto/core` y lo deja
 * en el paquete; las comprobaciones pueden entregar otro antes de que cargue la página.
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
