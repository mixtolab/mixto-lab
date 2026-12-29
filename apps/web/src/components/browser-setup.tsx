"use client";

import { documentNonce } from "@/lib/csp-nonce";
import { setZodJitless } from "@/lib/zod-jitless";

/**
 * Browser-side settings that run on loading the app, before anything validates data or opens a menu
 * (ADR 0058).
 *
 * - Zod, the first time it validates an object, tries whether it can build a faster validator with
 *   `Function`. The content policy does not let it (it does not open `'unsafe-eval'`), and the
 *   browser reports the violation even though Zod catches it. With `jitless` it does not try and
 *   validates the usual way. It is set without importing Zod (`lib/zod-jitless.ts`), so that no
 *   screen loads it for this.
 * - Radix menus and dialogs, on opening, lock the page scroll with a `<style>` tag they add to the
 *   page. The library that writes it puts on it the nonce it finds in `__webpack_nonce__`, the
 *   variable other style libraries also read. Here that variable returns the nonce of the document,
 *   the same one the theme and the editor use, and reads it at that moment: it does not depend on
 *   the document already having it when this file loads.
 */
if (typeof document !== "undefined") {
  setZodJitless();
  Object.defineProperty(globalThis, "__webpack_nonce__", {
    get: documentNonce,
    // Whoever writes here would want to set the nonce, and that of the document is the one that
    // holds: it is ignored, instead of failing as writing to a read-only property fails.
    set: () => {},
    configurable: true,
  });
}

export function BrowserSetup(): null {
  return null;
}
