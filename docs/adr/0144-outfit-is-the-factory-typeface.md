# 0144. The factory typeface is Outfit, served from the app

Phase and task: -

Date: 2026-11-25. Status: in main, not reviewed. Fix (level N3). The team decided the typeface on
25-Nov-2026. It does not touch `packages/core/schemas/`: the saved theme's shape is unchanged.

## What was decided

1. **The factory theme of version 2** uses `Outfit, system-ui, sans-serif` for text; titles and charts
   follow it (ADR 0141). Code keeps `ui-monospace, monospace`: Outfit has no mono. The version 1
   snapshot is unchanged.
2. **Saved themes** are only differences, so no new conversion: whoever did not change their typeface
   gets Outfit and whoever chose one keeps it. A version 1 theme with `system-ui, sans-serif` counts,
   for the conversion, as unchanged, and gets Outfit.
3. **The file** is in `apps/web/src/fonts/outfit/`, without an npm package:
   - `outfit-variable.woff2` is `fonts/variable/Outfit[wght].woff2` of the typeface project's repository
     (`github.com/Outfitio/Outfit-Fonts`, commit `902773808eb372f70fb34e8946dd1ffe604efc79`), without changes,
     only with another name. SHA-256: `d7340c446921781adfcf7c8fbffab32867904caa14cf6170533f5a58e2051e1b`
     (`shasum -a 256 apps/web/src/fonts/outfit/outfit-variable.woff2`).
   - `OFL.txt` is that of the same commit.
4. **License:** SIL Open Font License 1.1, without a reserved name. The license names "The Outfit
   Project Authors" as holder. It allows bundling and redistributing the typeface with a program
   together with its notice and license, and forbids selling it alone. The Docker image distributes the
   typeface, so it carries the full `OFL.txt` in `/app/licenses/fonts/outfit/OFL.txt` (orchestrator's
   decision, 25-Nov-2026). It is not placed next to the built WOFF2: that folder is web-served and Next
   renames the file. One folder per typeface, so two `OFL.txt` do not overwrite each other. The WOFF2's
   `name` table also carries the copyright notice (name 0), a sentence naming the license with its URL
   (name 13) and the URL alone (name 14), but not the full text. `deploy/dockerfile.test.mjs` goes red
   if a typeface in `apps/web/src` lacks its license copy in the Dockerfile's final stage, or if
   `.dockerignore` excludes it.
5. **Loading uses `next/font/local`** in `app/layout.tsx`. Next copies the file to
   `/_next/static/media/`, hash in the name: the app serves it with
   `public, max-age=31536000, immutable`, it fits `font-src 'self'` without policy changes, and the
   first response preloads it via the `Link` header. `proxy.ts` and `next.config.ts` do not change (the
   Dockerfile only adds the license copy), and installers have nothing new to do.
6. **The theme, not loading, decides which typeface is used.** The app only declares the face; `body`
   and titles still use `--mx-font-sans` and `--mx-font-heading`. The class Next requires only defines
   an unread variable.
7. **`font-display: optional`.** So text never jumps between typefaces however late the file is: the
   browser uses it only if available when drawing starts (with a very short grace period, and the file
   is preloaded), otherwise it keeps the fallback for that whole document. The file stays cached and the
   next load shows Outfit.
   - `swap` was rejected: it is the jump itself.
   - `block` was rejected: it hides text and, if the file exceeds the browser's deadline, jumps. "No
     jump" would depend on beating a deadline.

## What a slow first visit sees

`font-display: optional` stays (orchestrator's decision, 25-Nov-2026): it keeps text from jumping. A
first-time visitor without the file cached, on a network where it misses the browser's grace period:

- sees the full screen, with its colors and usual sizes, text in the system typeface (`system-ui`),
  legible from first paint;
- when the file arrives, drawn text **does not change**;
- the browser caches the file, and the next full page load shows Outfit.

The Chromium walkthrough "si el archivo llega tarde" checks it: holds the file, measures the painted
title, releases it and measures again; after reload it shows Outfit. **Not tested:** which typeface text
appearing later takes during in-app navigation, which does not reload the document. Either way, no data
is lost.

## What is assumed, and what happens if it fails

- **That the file arrives in time.** Not always: see "What a slow first visit sees".
- **That once cached, the next load shows Outfit.** The walkthrough assumes it. Run five times each with
  12 processes occupying the machine
  (`~/.mixto/e2e-con-turno.sh letra.spec.ts letra-telefono.spec.ts --repeat-each=5`, 30 of 30). That
  does not prove it under any load: if the browser failed to, the walkthrough would go red, and it must
  not be masked by retrying.
- **That Next names the family like the constant** (`const Outfit = localFont(…)` declares
  `font-family: Outfit`). Checked in the stylesheet built by Next 16.4.6
  (`grep -rhoE "@font-face ?\{[^}]*Outfit[^}]*\}" apps/web/.next/static`). Next does not promise it. If
  a new version changes it, the system typeface shows and nothing is lost; the typeface walkthroughs go
  red. `factory-font.test.ts` compares the constant's name with the theme's.
- **That Outfit has what the theme needs.** `factory-font.test.ts` reads the file: a weight axis
  covering 400, 500 and 600, and tabular figures (`tnum`) for tables. The walkthrough checks in Chromium
  that the three weights give different widths.
- **That characters the typeface lacks** (other alphabets) fall back letter by letter, as CSS does with
  any family list.
- **Browsers:** walkthroughs run only in Chromium. `optional` and variable `woff2` were not tested
  elsewhere.

## What checks it

- `packages/core/src/theme.test.ts`, "la letra de fábrica": Outfit in text, titles and charts; version 1
  snapshot unchanged; a theme that chose a typeface keeps it.
- `apps/web/src/factory-font.test.ts`: the file exists, is the official one (by checksum), has the
  license beside and inside it, the weights and `tnum`, and is named as the theme names it.
- `deploy/dockerfile.test.mjs`: the image carries each app typeface with its license.
- `apps/web/e2e/letra.spec.ts` and `letra-telefono.spec.ts`: light and dark, the rendering engine
  reports title and text using the app's typeface (not the fallback or a locally installed one); no
  cross-origin requests; preload and long cache; with the file held, painted text does not change when
  it arrives.

## For the tasks that follow

- **Another app typeface** needs its folder with `OFL.txt` (or its license) and a `COPY` line in the
  Dockerfile. The image test currently recognizes only `OFL.txt`.
- **Chart layer (task 2):** `chartTheme` delivers `Outfit, system-ui, sans-serif`. A canvas chart does
  not repaint if the typeface arrives later: wait for `document.fonts.ready` before drawing.
  `apps/chart-gallery` uses the factory theme without loading the file, so it shows whatever the machine
  has. Note of 25-Nov-2026 (task 2): the layer waits for the theme typeface's faces, not
  `document.fonts.ready`, and does not measure with an unloaded one. See ADR 0142, point 10.
- **F3 (theme editor):** a new bundled or uploaded typeface needs its file and `@font-face`. The theme
  already names it by family. Uploaded typefaces cannot use `next/font`: the app must serve them and
  decide on preload.
- If the team prefers always showing Outfit even if text hides briefly, change `display: "block"` in
  `layout.tsx` and the late-typeface test.
- The file has no italic: the browser synthesizes it.

## Note of 25-Nov-2026

The theme adds a fourth weight, 300 (`figure`), for indicator figures. Same variable file;
`factory-font.test.ts` and the typeface walkthroughs now check all four. See [ADR
0149](0149-tinta-factory-theme.md).
