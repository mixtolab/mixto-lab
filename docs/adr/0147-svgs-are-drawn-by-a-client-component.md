# 0147. SVG drawings are made by a client component

Phase and task: F2

Date: 2026-11-25. Status: in main, not reviewed. Fix.

## What was happening

`/settings/appearance` sometimes brought a `style="display:none"` in the HTML, which the content policy blocks
(ADR 0058). The app does not write it: React writes it.

1. A server component's output travels in rows (the component payload). Past 3200 serialized characters
   in a row, React sends what follows in separate rows (`deferTask` in
   `react-server-dom-turbopack-server`, Next 16.4.6). In the two appearance pages, some swatches'
   `<rect>` ended up like this: `<svg …>` with `"children":"$L29"`.
2. When building the HTML, that row may not have arrived. It depends on how chunks fall, hence only
   sometimes.
3. If the drawing's surroundings were already sent (a loading boundary exists: `w/[slug]/loading.tsx`),
   React sends the missing part later in a hidden container. In HTML it is `<div hidden>`, which the
   policy allows. Inside an `<svg>` it is `<svg aria-hidden="true" style="display:none">`, and inside a
   `<math>`, `<math … style="display:none">` (`writeStartSegment` in `react-dom-server`, React 19.3.1).

Real users hit it like the walkthrough did. Without its style, the container stays visible until React's
script moves its content: a sizeless `<svg>` may briefly take space. No data is lost or overexposed: it
holds only the swatch.

## What was decided

**An `<svg>` or `<math>` goes in a `"use client"` file.** Then only its data travels in the payload and
the drawing is built whole with the HTML: no part can arrive late. If the whole component arrives late,
it is awaited in HTML context (`<div hidden>`). Color swatches move to `components/color-swatch.tsx`,
used by the appearance page and the catalog. Having little or no interactivity is irrelevant: the
directive serves this.

The content policy is unchanged, no `unsafe-inline`, and the pages stay in the walkthroughs' warning
check.

Discarded:

- **Loosening the policy** (`unsafe-inline` or the hash of `display:none` with `unsafe-hashes`): it
  opens `style` attributes on every page.
- **Shrinking the page** below 3200 characters: depends on the number of tokens.
- **Removing `loading.tsx`**: React uses the same container under any loading boundary.
- **Patching React**: changes `pnpm-lock.yaml` and must be maintained every version.

## How it is checked

- `app/w/[slug]/settings/appearance/partes-tarde.test.tsx` always provokes the case: it delivers late,
  batch by batch with the outside already sent, everything from a server component of the two real
  pages, with the app's React. A control test pins down the React assumption. A list in the test says
  what is client.
- `e2e/apariencia-en-partes.spec.ts` checks in the built app that screens under `w/[slug]/loading.tsx`
  send no `<svg>` or `<math>` in parts.
- `src/svg-de-cliente.test.ts` forbids writing one in a file without `"use client"`.

## What is assumed

- **`lucide-react` icons are safe** because the library draws the SVG in a `"use client"` module. If a
  version stopped, the walkthrough goes red on the screens it checks.
- **`components/logo.tsx` remains an exception** to the rule: it is used by the shell, which is client,
  and by the public layout, which has no loading boundary above (Next adds one only where `loading.tsx`
  exists), so the HTML waits for it whole. The same test goes red if `app/loading.tsx` or a `Suspense`
  appears in the root layout. If it failed, this same warning would occur.

## For the tasks that follow

- **A new drawing** goes in a client component and receives no server elements (`children`) to put
  inside: they would still travel in parts. The text rule misses that case.
- **Charts (F2):** server-drawn SVG falls under this rule.
- **The logo:** when editable, simplest is to meet the rule and drop the exception. First confirm that
  `(public)/layout.tsx` can still draw it.
- **If React stops using `style` in those containers**, the control test of `partes-tarde.test.tsx` goes
  red, and the rule can be revisited then.
