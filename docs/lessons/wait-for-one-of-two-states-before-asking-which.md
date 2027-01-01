# Wait until one of two states is there before asking which one it is

Date: 2026-12-31

**What happened.** Two walks on a phone waited a whole minute for a button that was never going to be
there. The panel that the button opens was already open. They passed on a computer with nothing else to do.

**Cause.** The helper asked `isVisible()` right after going to the screen. That call does not wait: while
the screen loads it answers that the panel is not there, so the helper went to look for its button.

**Since then.** A helper with two ways waits first for either of them (`one.or(other)`), and only then asks
which one it is.

**Guarded by.** `traerTabla` in `apps/web/e2e/modelos.ts`, used by `apps/web/e2e/modelos-telefono.spec.ts` and
`apps/web/e2e/data-place.spec.ts`.
