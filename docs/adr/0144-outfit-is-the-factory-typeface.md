# 0144. The factory typeface is Outfit, served from the app

Date: 2026-11-25. Status: in main, not reviewed. Fix (level N3). The team decided the typeface on 25-Nov-2026.
It does not touch `packages/core/schemas/`: the shape of the saved theme does not change.

## What was decided

1. **The factory theme of version 2** uses `Outfit, system-ui, sans-serif` for text; titles and charts follow
   it (ADR 0141). Code stays with `ui-monospace, monospace`: Outfit has no mono version. The snapshot of
   version 1 does not change.
2. **Saved themes** are only differences, so there is no new conversion: whoever did not touch their typeface
   moves to Outfit and whoever chose one keeps it. A version 1 theme with `system-ui, sans-serif` is, for the
   conversion, one that did not touch it, and moves to Outfit.
3. **The file** is in `apps/web/src/fonts/outfit/`, without an npm package:
   - `outfit-variable.woff2` is `fonts/variable/Outfit[wght].woff2` of the typeface project's repository
     (`github.com/Outfitio/Outfit-Fonts`, commit `902773808eb372f70fb34e8946dd1ffe604efc79`), without changes,
     only with another name. SHA-256: `d7340c446921781adfcf7c8fbffab32867904caa14cf6170533f5a58e2051e1b`
     (`shasum -a 256 apps/web/src/fonts/outfit/outfit-variable.woff2`).
   - `OFL.txt` is that of the same commit.
4. **License:** SIL Open Font License 1.1, without a reserved name. The holder the license states is "The
   Outfit Project Authors". It allows including and redistributing the typeface with a program if it goes with
   its notice and its license, and forbids selling it alone. The Docker image distributes the typeface, so it
   carries its whole `OFL.txt` in `/app/licenses/fonts/outfit/OFL.txt` (decision of the orchestrator,
   25-Nov-2026). It is not put next to the built WOFF2: that folder is served over the web and Next changes the
   file's name. One folder per typeface, so that two `OFL.txt` do not overwrite each other. Besides, the WOFF2
   brings in its `name` table the authorship notice (text 0), a sentence that names the license with its
   address (text 13) and the address alone (text 14), but not the full text. `deploy/dockerfile.test.mjs` goes
   red if a typeface of `apps/web/src` does not have the copy of its license in the final stage of the
   Dockerfile, or if `.dockerignore` leaves it out.
5. **Loading uses `next/font/local`** in `app/layout.tsx`. Next copies the file to `/_next/static/media/`,
   with the hash in the name: the app itself serves it with `public, max-age=31536000, immutable`, it fits in
   `font-src 'self'` without touching the policy, and the first response preloads it with the `Link` header.
   `proxy.ts` and `next.config.ts` do not change (the Dockerfile only adds the copy of the license), and whoever
   installs has nothing new to do.
6. **Which typeface is used is said by the theme, not by the loading.** The app only declares the face; `body`
   and titles keep taking `--mx-font-sans` and `--mx-font-heading`. The class Next asks to put only defines a
   variable nobody reads.
7. **`font-display: optional`.** With this the text never jumps from one typeface to another, however late the
   file is: the browser uses it only if it has it on starting to draw (it gives a very short margin, and the
   file goes preloaded) and, if not, keeps the fallback one in all that document. The file stays saved and the
   next load comes out with Outfit.
   - `swap` was discarded: it is the jump itself.
   - `block` was discarded: it hides the text and, if the file goes past the browser's deadline, it jumps.
     "Without a jump" would depend on something taking less than a deadline.

## What a slow first visit sees

`font-display: optional` stays this way (decision of the orchestrator, 25-Nov-2026): it keeps the text from
jumping. Whoever enters for the first time, without the file saved and over a network where it does not arrive
within the browser's margin:

- sees the whole screen, with its colors and its usual size, and the text in the system typeface
  (`system-ui`), legible from when it is drawn;
- when the file finishes arriving, the already drawn text **does not change**;
- the browser saves the file, and the next full load of a page comes out with Outfit.

It is checked, in Chromium, by the walk "si el archivo llega tarde": it holds back the file, measures the
already painted title, releases it and measures it again; after reloading, it comes out with Outfit. **It was
not tested** which typeface the text takes that appears later when navigating inside the app, which does not
load the document again. Whichever it is, no data is lost.

## What is assumed, and what happens if it fails

- **That the file arrives in time.** Not always: see "What a slow first visit sees".
- **That, with the file already saved, the next load comes out with Outfit.** The walk assumes it. It was run
  five times each with 12 processes occupying the machine
  (`~/.mixto/e2e-con-turno.sh letra.spec.ts letra-telefono.spec.ts --repeat-each=5`, 30 of 30). It does not
  prove that it holds with any load: if the browser did not make it, the walk would go red, and it must not be
  covered up by retrying.
- **That Next names the family like the constant** (`const Outfit = localFont(…)` declares
  `font-family: Outfit`). It was checked in the sheet built with Next 16.4.6
  (`grep -rhoE "@font-face ?\{[^}]*Outfit[^}]*\}" apps/web/.next/static`). Next does not promise it. If a new
  version changes it, the system typeface is seen and nothing is lost; the typeface walks go red.
  `factory-font.test.ts` compares the name of the constant with that of the theme.
- **That Outfit brings what the theme asks of it.** `factory-font.test.ts` reads the file: a weight axis that
  covers 400, 500 and 600, and figures of the same width (`tnum`) for tables. The walk checks in Chromium that
  the three weights give different widths.
- **That the characters the typeface does not bring** (other alphabets) fall to the fallback letter by letter,
  as CSS does with any list of families.
- **Browsers:** the walks run only in Chromium. `optional` and variable `woff2` were not tested in other
  browsers.

## What checks it

- `packages/core/src/theme.test.ts`, "la letra de fábrica": Outfit in text, titles and charts; the snapshot of
  version 1 without changes; the theme that chose a typeface keeps it.
- `apps/web/src/factory-font.test.ts`: the file is there, it is the official one (by its checksum), it has the
  license next to it and inside, the weights and `tnum`, and it is called as the theme names it.
- `deploy/dockerfile.test.mjs`: the image carries each typeface of the app with its license.
- `apps/web/e2e/letra.spec.ts` and `letra-telefono.spec.ts`: in light and in dark, the drawing engine says that
  the title and the text come out with the app's typeface (not with the fallback or with one installed on the
  machine); no request goes to another origin; preload and long cache; and with the file held back, the already
  painted text does not change when it arrives.

## For the tasks that follow

- **Another typeface in the app** asks for its folder with its `OFL.txt` (or the license it has) and its
  `COPY` line in the Dockerfile. The image test today only recognizes `OFL.txt`.
- **Chart layer (task 2):** `chartTheme` delivers `Outfit, system-ui, sans-serif`. A chart drawn on a canvas
  does not repaint itself if the typeface arrives later: it is advisable to wait for `document.fonts.ready`
  before drawing. `apps/chart-gallery` uses the factory theme and does not load the file, so there whatever
  typeface is on the machine is seen. Note of 25-Nov-2026 (task 2): the layer waits for the faces of the
  theme's typeface, not `document.fonts.ready`, and does not measure with one that did not load. See ADR 0142,
  point 10.
- **F3 (theme editor):** a new included or uploaded typeface needs its file and its `@font-face`. The theme
  already names it by its family. An uploaded typeface cannot go through `next/font`: it will have to be served
  from the app and its preload decided.
- If the team prefers to always see Outfit even at the cost of hiding the text for a moment, the change is
  `display: "block"` in `layout.tsx` and the test of the typeface that arrives late.
- There is no italic in the file: if something uses italic, the browser slants it on its own.

## Note of 25-Nov-2026

The theme adds a fourth weight, 300 (`figure`), for the figure of an indicator. It comes out of the same
variable file, and `factory-font.test.ts` and the typeface walks now look at all four. See
[ADR 0149](0149-tinta-factory-theme.md).
