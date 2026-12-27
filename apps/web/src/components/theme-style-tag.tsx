"use client";

import { nonceForRender } from "@/lib/csp-nonce";

/**
 * La etiqueta del tema. Va del lado del navegador porque al navegar sin recargar la página el
 * nonce que vale es el del documento, no el de la petición que trajo la pantalla nueva.
 */
export function ThemeStyleTag({ css, nonce }: { css: string; nonce: string | undefined }) {
  return (
    <style data-mixto-theme="" nonce={nonceForRender(nonce)}>
      {css}
    </style>
  );
}
