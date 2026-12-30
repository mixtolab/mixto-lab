# 0149. The factory theme takes the values of Tinta

Phase and task: Fix

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). Fix (level N3). The mockup review chose
the direction, by the team's decision (ADR 0146, "Chosen direction"). No sensitive paths: the theme
schema is unchanged.

## What was decided

1. **The factory theme is Tinta**, light and dark: colors, `radius` 2, `spacingUnit` 5, comfortable
   density and `chartFontSize` 12. The list is the «Tinta (chosen)» section of
   [`values.md`](../brand/mockup/values.md). `packages/core/src/theme-tinta.test.ts` reads it and
   compares it token by token with `factoryTheme`: the 39 colors per mode, the 4 settings, the new text
   steps, weight 300, radius 16 and table row. The reader is strict: an unrecognized row goes red. No
   new tokens or schema version, and the version 1 snapshot is unchanged.
2. **The raw color scale is Tinta's.** The old blues, grays and others are removed: nothing used them
   and the token catalog would keep showing them. Now: `ink` (warm grays) and one family per hue.
3. **The grid follows muted.** Tinta sets `chartGrid` equal to `muted` (`#e9e6de` and `#282622`), softer
   than the border. Before it followed `border`. We change what it follows (`COLOR_FOLLOWS`) rather than
   make it a standalone color, so grid and the rest keep changing together (ADR 0141). Effect on a saved
   theme without `chartGrid`: changing `border` no longer moves the grid; changing `muted` does.
4. **Weight 300 is called `figure`.** The mockup calls it `light`, but the class would be `font-light`,
   a Tailwind name `theme-tailwind.test.ts` forbids in components. The other three weights are already
   named by role. The primitive is 300.
5. **Panel radius is fixed:** `RADIUS_PANEL` 16, variable `--mx-radius-panel`, class `rounded-panel`.
   Like `RADIUS_PILL`, it ignores the base radius.
6. **Text steps `display` (40/44) and `displaySmall` (32/36).** `display` also carries the −0.01 em
   tracking the list says (`--mx-text-display-tracking`). The list does not give it to `displaySmall`,
   so it has none.
7. **The table row is 44 comfortable, 40 compact.** The list states it as `tableRowHeight` + 12; it is
   stored in the token so no component adds 12 itself.

Left out, as another change states: chart, block and sparkline treatments, the phone shell, suggestions
and filters. The table header is unchanged too: it stays on `muted`, part of the table treatment with
its 2 px rule. No screen yet uses the new steps, the `figure` weight or `rounded-panel`.

## What a workspace with a saved theme sees

Saved data are differences from factory (ADR 0141), never rewritten.

- **No changes:** all Tinta.
- **Some changes:** keeps its own and gets Tinta for the rest. What follows an own color follows it
  (with its own `border`, axes and tooltip border). The focus ring does not follow primary: changing
  only `primary` leaves the ring in Tinta ink.
- **Version 1:** values equal to the version 1 snapshot move to Tinta; different ones are kept.

This is tested by `packages/core/src/theme.test.ts` («un espacio que cambió algunos colores…», «la grilla
sigue al atenuado» and «se lee y se ve igual»).

**A partial theme can become unreadable.** An own color combines with a background or text that changed
underneath. Measured with the 4.5 rule over the app's 24 pairs:

- `packages/core/fixtures/theme/v2-default.json` (the previously seeded theme, converted): 14 pairs
  under 4.5; worst, `primaryForeground` over `primary` in dark, 1.23;
- a theme that only writes `light.primaryForeground: "#000000"`: 1.22.

Reproduce by substituting that theme for `factoryTheme` in the test «todos los pares de texto sobre
fondo…» of `theme.test.ts`, with `resolveTheme(readStoredTheme(tema).overrides)`; the PR includes the
command. That is the cost of saving differences, unchanged here: nothing saved is lost or corrupted.
Today a theme changes only in the database (no editor), and another change says there are no
installations outside tests. Another change asks to solve the fully-seeded-theme case **before the next
factory change**, and this is that change.

## The mockup stays frozen

`comprobar.ts` used the live code both as the «Today» column and as each direction's base. With Tinta in
code, the mockup ended up built on itself. Regenerating that way showed: 80 lines of the «Tinta
(chosen)» section came to say `same` (their token values unchanged, and `theme-tinta.test.ts` stayed
green, noticing nothing), `temas.js`'s table row went from 32 to 44 in Tinta, whose HTML adds 12 again,
and 28 to 40 in Señal, which adds 8; Señal's grid changed and the cover picked up Tinta.

Now it builds on `antes-de-tinta.json`: the theme, what each color and typeface follows, scales and
contrast pairs of commit `acdd361`. `foto.mts` generates it by extracting that commit, and
`foto.mts --comprobar` says whether the file matches its output. `base.ts` resolves each direction as
`resolveTheme` did then. The theme v2 schema is still the app's. A contrast pair the app adds later does
not enter the mockup: the app's factory-theme test measures it.

**Assumption:** `foto.mts` needs that commit in the history and `zod` installed. Without them it fails;
the mockup still generates from the saved snapshot. This section replaces ADR 0146's note (that
`--comprobar` asks to regenerate) and its assumption that "today" is main's.

Neither the local check nor the gate runs `comprobar.ts --comprobar` or `foto.mts --comprobar`
(`grep -n "comprobar.ts\|foto.mts" ~/.mixto/ci-local.sh ~/.mixto/compuerta.sh`): stale generated files
only show when run by hand.

Since the test reads a file outside its package, `packages/core/turbo.json` declares it a `test` input.
Otherwise a document-only change could come out green from turbo cache
(`pnpm turbo run test --filter=@mixto/core --dry=json` lists the inputs).

**Note of 26-Nov-2026:** that declaration is gone. The `test` task runs without turbo cache for all
packages and `packages/core/turbo.json` was deleted ([ADR
0165](0165-tests-run-without-the-turbo-cache.md)).

## What is assumed, and what happens if it fails

- **That the section keeps its titles, the «Proposal» column forms** (bold, `same`, «follows another»)
  and scale phrases. If `comprobar.ts` changes format, the test goes red naming what it did not
  understand; it skips no rows.
- **That today's screens fit with spacing unit 5.** Checked with the PR's walkthroughs; a screen without
  one could look tight, with no data lost.

## For the tasks that follow

- Page titles and indicator figures use `text-display` (phone: `text-display-small`); figures also
  `font-figure`. Analyst panel and sheets use `rounded-panel`.
- The mockup also draws the phone title (`displaySmall`) with −0.01 em, unlisted. Screens decide whether
  to add it to the step.
- The tables task decides on a background-less header (`componentColors.tableHeader`).
- The chart layer needs the comparison series in `chartAxisLabel` (ADR 0146).
- The theme editor (F3) should warn if a pair stays under 4.5 after combining with factory.
