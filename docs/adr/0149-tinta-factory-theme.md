# 0149. The factory theme takes the values of Tinta

Date: 2026-11-25. Status: accepted, reviewed (boundary F2-1). Fix (level N3). The direction was chosen by the
review of the mockup by the team's decision (ADR 0146, "Chosen direction"). It does not touch sensitive paths:
the theme schema does not change.

## What was decided

1. **The factory theme is Tinta**, in light and in dark: the colors, `radius` 2, `spacingUnit` 5, comfortable
   density and `chartFontSize` 12. The list is the «Tinta (chosen)» section of
   [`values.md`](../brand/mockup/values.md). `packages/core/src/theme-tinta.test.ts` reads it and compares it
   token by token with `factoryTheme`: the 39 colors in each mode, the 4 settings, the new text steps, weight
   300, radius 16 and the table row. The reader is strict: a row it does not understand goes red. There are no
   new tokens or new schema version, and the snapshot of version 1 does not change.
2. **The raw color scale is that of Tinta.** The blues, grays and others from before are removed: nothing used
   them any more and the token catalog would have kept showing them. Now they are `ink` (warm grays) and one
   family per hue.
3. **The grid follows the muted one.** Tinta asks for `chartGrid` equal to `muted` (`#e9e6de` and `#282622`),
   softer than the border. Before it followed `border`. What it follows (`COLOR_FOLLOWS`) is changed instead of
   turning it into a loose color: that way the grid and the rest keep changing together (ADR 0141). Effect on a
   saved theme that did not write `chartGrid`: changing `border` no longer moves the grid and changing `muted`
   does.
4. **Weight 300 is called `figure`.** The mockup names it `light`, but the class would be `font-light`, a
   Tailwind name that the rule of `theme-tailwind.test.ts` forbids writing in a component. The other three
   weights are already named by their role. The primitive is 300.
5. **The radius of panels is fixed:** `RADIUS_PANEL` 16, variable `--mx-radius-panel`, class `rounded-panel`.
   It does not follow the base radius, like `RADIUS_PILL`.
6. **Text steps `display` (40/44) and `displaySmall` (32/36).** `display` also carries the −0.01 em tracking the
   list says (`--mx-text-display-tracking`). The list does not put it on `displaySmall`, so it does not have it.
7. **The table row measures 44 comfortable and 40 compact.** The list says it as `tableRowHeight` + 12; it is
   saved in the token, so that no component adds 12 on its own.

Left out, as another change says: the treatment of charts, of the block and of the sparkline, the shell on
phone, and suggestions and filters. The table header is not changed either: it stays over `muted`; it is part
of the treatment of the table, together with its 2 px rule. No screen uses yet the new steps, the `figure`
weight or `rounded-panel`.

## What a workspace with a saved theme sees

What is saved are differences over the factory one (ADR 0141), and it is not rewritten.

- **Without changes:** it sees all of Tinta.
- **With some changes:** it keeps its own and sees Tinta in everything else. What follows a color of its own
  follows it (with its own `border`, the axes and the border of the notice). The focus ring does not follow the
  primary: whoever changed only `primary` sees the ring in the Tinta ink.
- **Version 1:** what was equal to the snapshot of version 1 moves to Tinta; what is different is kept.

This is tested by `packages/core/src/theme.test.ts` («un espacio que cambió algunos colores…», «la grilla
sigue al atenuado» and «se lee y se ve igual»).

**A partial theme can end up unreadable.** An own color is combined with a background or a text that changed
underneath. Measured with the 4.5 rule over the 24 pairs of the app:

- `packages/core/fixtures/theme/v2-default.json` (the theme seeded before, converted): 14 pairs under 4.5; the
  worst, `primaryForeground` over `primary` in dark, 1.23;
- a theme that only writes `light.primaryForeground: "#000000"`: 1.22.

It is reproduced by putting that theme in place of `factoryTheme` in the test «todos los pares de texto sobre
fondo…» of `theme.test.ts`, with `resolveTheme(readStoredTheme(tema).overrides)`; the PR brings the command. It
is the cost of saving differences, which does not change here: nothing saved is lost or corrupted. Today a theme
is only changed in the database (there is no editor), and another change says there are no installations outside
tests. Another change asks to solve the case of the whole seeded theme **before the next change of the factory
one**, and this is that change.

## The mockup stays frozen

`comprobar.ts` used the live code as the «Today» column and also as the base of each direction. With Tinta in the
code, the mockup ended up mounted on itself. Measured on regenerating it that way: 80 lines of the «Tinta
(chosen)» section came to say `same` (the values of their tokens did not change, and `theme-tinta.test.ts`
stayed green: it did not notice), the table row of `temas.js` went from 32 to 44 in Tinta, which its HTML adds
again with 12, and from 28 to 40 in Señal, which adds 8; Señal changed its grid and the cover took Tinta.

Now it is mounted on `antes-de-tinta.json`: the theme, what each color and typeface follows, the scales and the
contrast pairs of commit `acdd361`. `foto.mts` generates it by extracting that commit, and
`foto.mts --comprobar` says whether the file is what comes out of it. `base.ts` resolves each direction as
`resolveTheme` did then. The theme v2 schema is still that of the app. A contrast pair the app adds later does
not enter the mockup: the app's test over the factory theme measures it.

**Assumption:** `foto.mts` needs that commit in the history and `zod` installed. Without them it fails; the
mockup is still generated with the saved snapshot. The note in ADR 0146, which says that `--comprobar` asks to
generate again, and its assumption that the "today" is that of main are replaced by this section.

Neither the local check nor the gate runs `comprobar.ts --comprobar` or `foto.mts --comprobar`
(`grep -n "comprobar.ts\|foto.mts" ~/.mixto/ci-local.sh ~/.mixto/compuerta.sh`): if what is generated gets old,
it is only seen on running them by hand.

Since the test reads a file from outside its package, `packages/core/turbo.json` declares it as an input of
`test`. Without that, a change only in the document could come out green from the turbo cache
(`pnpm turbo run test --filter=@mixto/core --dry=json` lists the inputs).

**Note of 26-Nov-2026:** that declaration no longer exists. The `test` task goes without turbo cache for all
packages and `packages/core/turbo.json` was deleted
([ADR 0165](0165-tests-run-without-the-turbo-cache.md)).

## What is assumed, and what happens if it fails

- **That the section keeps its titles and the forms of the «Proposal» column** (bold, `same`, «follows another»)
  and the phrases of the scales. If `comprobar.ts` changes format, the test goes red and says what it did not
  understand; it does not skip rows.
- **That today's screens fit with spacing unit 5.** It was checked with the walks of the PR; a screen without a
  walk could look tight, without losing any data.

## For the tasks that follow

- Page titles and the figure of an indicator use `text-display` (on phone, `text-display-small`); the figure,
  also `font-figure`. The analyst panel and the sheets use `rounded-panel`.
- The mockup draws the phone title (`displaySmall`) also with −0.01 em, which its list does not say. The
  screens decide whether they add it to the step.
- The tables task decides the header without a background (`componentColors.tableHeader`).
- The chart layer needs the comparison series in `chartAxisLabel` (ADR 0146).
- The theme editor (F3) should warn if a pair stays under 4.5 after combining it with the factory one.
