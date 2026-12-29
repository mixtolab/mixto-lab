"use client";

import { nonceForRender } from "@/lib/csp-nonce";

/** The grid positions. Like that of the theme, it carries the document nonce (ADR 0058). */
export function GridStyle({ css, nonce }: { css: string; nonce: string | undefined }) {
  return (
    <style data-mixto-grid="" nonce={nonceForRender(nonce)}>
      {css}
    </style>
  );
}
