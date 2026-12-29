"use client";

import { nonceForRender } from "@/lib/csp-nonce";

/**
 * The theme tag. It goes on the browser side because on navigating without reloading the page the
 * nonce that holds is that of the document, not that of the request that brought the new screen.
 */
export function ThemeStyleTag({ css, nonce }: { css: string; nonce: string | undefined }) {
  return (
    <style data-mixto-theme="" nonce={nonceForRender(nonce)}>
      {css}
    </style>
  );
}
