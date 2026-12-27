"use client";

import { nonceForRender } from "@/lib/csp-nonce";

/** Las posiciones de la grilla. Como la del tema, lleva el nonce del documento (ADR 0058). */
export function GridStyle({ css, nonce }: { css: string; nonce: string | undefined }) {
  return (
    <style data-mixto-grid="" nonce={nonceForRender(nonce)}>
      {css}
    </style>
  );
}
