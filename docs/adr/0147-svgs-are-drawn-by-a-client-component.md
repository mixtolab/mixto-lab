# 0147. SVG drawings are made by a client component

Date: 2026-11-25. Status: in main, not reviewed. Fix.

## What was happening

`/settings/appearance` sometimes brought a `style="display:none"` in the HTML, which the content policy blocks
(ADR 0058). The app does not write it: React writes it.

1. What a server component writes travels in rows (the component payload). Past 3200 serialized characters in a
   row, React sends what follows in separate rows (`deferTask` in `react-server-dom-turbopack-server`, Next
   16.4.6). In the two appearance pages, the `<rect>` of some swatches ended up like this: `<svg …>` with
   `"children":"$L29"`.
2. On building the HTML, that row may not have arrived yet. It is a matter of how the pieces fall, and that is
   why it happened only sometimes.
3. If what surrounds the drawing was already sent (there is a loading boundary: `w/[slug]/loading.tsx`), React
   sends the missing part afterwards, inside a hidden container. In HTML it is `<div hidden>`, which the policy
   lets through. Inside an `<svg>` it is `<svg aria-hidden="true" style="display:none">`, and inside a `<math>`,
   `<math … style="display:none">` (`writeStartSegment` in `react-dom-server`, React 19.3.1).

The same happened to a person as to the walk. Without its style, the container stays in view until React's
script moves its content: an `<svg>` without a size of its own can take up space for a moment. No data is lost
or shown in excess: what it carries inside is the swatch itself.

## What was decided

**An `<svg>` or a `<math>` goes in a file with `"use client"`.** That way only its data travels in the payload
and the drawing is built whole on making the HTML: there is no part of it that can arrive late. If what arrives
late is the whole component, it is waited for in HTML context (`<div hidden>`). The color swatches move to
`components/color-swatch.tsx`, which the appearance page and the catalog use. That it has little or nothing
interactive does not matter: the directive is there for this.

The content policy does not change, there is no `unsafe-inline` and the pages stay in the notice check of the
walks.

Discarded:

- **Loosening the policy** (`unsafe-inline` or the hash of `display:none` with `unsafe-hashes`): it opens
  `style` attributes on all pages.
- **Shrinking the page** so that it does not go past 3200 characters: it depends on how many tokens there are.
- **Removing `loading.tsx`**: React uses the same container under any other loading boundary.
- **Patching React**: it changes `pnpm-lock.yaml` and it has to be kept up in each version.

## How it is checked

- `app/w/[slug]/settings/appearance/partes-tarde.test.tsx` always provokes the case: it delivers late, one
  batch at a time and with the outside already sent, everything that comes out of a server component of the two
  real pages, with the app's React. A control test pins down the assumption about React. What is client is said
  by a list in the test.
- `e2e/apariencia-en-partes.spec.ts` checks in the built app that the screens under `w/[slug]/loading.tsx` do
  not send any `<svg>` or `<math>` in parts.
- `src/svg-de-cliente.test.ts` does not allow one to be written in a file without `"use client"`.

## What is assumed

- **The `lucide-react` icons are safe** because the library draws the SVG in a module with `"use client"`. If a
  version stops doing it, the walk goes red on the screens it looks at.
- **`components/logo.tsx` stays as an exception** to the rule: it is used by the shell, which is client, and the
  public layout, which has no loading boundary above (Next only puts one where there is a `loading.tsx`), so
  the HTML waits for it to arrive whole. The same test goes red if `app/loading.tsx` or a `Suspense` shows up in
  the root layout. If it failed, what happens is this same notice.

## For the tasks that follow

- **A new drawing** goes in a client component, and does not receive from the server elements (`children`) to
  put inside them: they would travel in parts all the same. The text rule does not see that case.
- **Charts (F2):** what is drawn in SVG on the server falls under this rule.
- **The logo:** when it can be touched, the simplest thing is for it to meet the rule and to remove the
  exception. First it has to be seen that `(public)/layout.tsx` can still draw it.
- **If React stops using `style` in those containers**, the control test of `partes-tarde.test.tsx` goes red,
  and the rule can be reviewed there.
