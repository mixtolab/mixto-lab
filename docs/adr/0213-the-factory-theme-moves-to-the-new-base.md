# 0213. The factory theme moves to the new base

Phase and task: -

Date: 2026-11-29. Status: accepted. It applies
[ADR 0198](0198-redesign-of-the-page-and-its-widgets.md). It changes a saved schema: the theme goes up to
version 3.

## What was happening

The team approved a new base for the design system (ADR 0198), but the app was still on Tinta: the
factory theme of the code was the previous one. Besides, the saved theme had nowhere to put three
values of the base: the favorable change, the unfavorable change and the track of a progress
bar.

A saved theme is **only what changes** with respect to the factory one. That makes changing the
factory one delicate: whoever never touched their theme gets the change, which is what is wanted; but whoever
changed a color would be left with a mix of the new base with colors they chose looking at Tinta.

## Decision

### 1. Version 3 of the theme

It is 2 plus three colors: `trendUp` (goes up), `trendDown` (goes down) and `chartTrack` (track). The
change stops using `success` and `danger`: those say that something went well or failed, and a theme
may want the red of a failure different from that of a fall.

### 2. The conversion from 2 to 3 does not change the theme of whoever touched it

- A theme **without any change** stays without changes and moves to the new base. An empty mode does not count
  as a change.
- A theme **with some change**, even if it is one setting, keeps the look it had, whole: it is
  completed with Tinta and **everything** is saved, also what today coincides with the new base.

Everything is saved, and not only what differs from the new base, so that the result does not depend on today's
factory theme. If it saved the difference, each later change of a factory value (the
corners and the space of another change, for example) would change the look of a converted theme in everything
that coincided, and would also change what the conversion delivers for one same document, which has
to stay fixed. The cost is a longer document.

For that Tinta stays in the code as a **frozen snapshot**, `factoryThemeV2`, written with literals, the same
as that of the version 1 theme already was. The test that compared the factory theme with
`docs/brand/mockup/values.md` now compares that snapshot.

What version 2 did not have is filled with what did that job then: goes up takes the value of
`success`, goes down that of `danger`, and the track that of `muted`.

The same holds for a version 1 theme, which goes through 2.

**What is assumed, and what happens if it fails.** It is assumed that whoever changed something wants to keep seeing what
they saw. If someone prefers the new base, they delete their changes and take it: they lose nothing, because
their changes stay saved until they delete them. The opposite case (giving the new base to whoever
had chosen colors over Tinta) has no way back without their redoing their theme.

### 3. The grid, the axis and its labels stop following another color

In version 2 they followed `muted`, `border` and `mutedForeground`. In the base they do not coincide with those
(grid, axis and ink 3), so they now have a factory value of their own. Consequence: whoever changes
`border` no longer moves the chart axis; if they want it, they change `chartAxis`. The three colors of the
chart tooltip stay as before.

A converted theme does not notice the change: the conversion leaves written the values it saw.

### 4. The states serve as text

The table of ADR 0198 put in `danger` the failure red (`#d03b3b`) and in `warning` the warning
amber (`#fab219`). But the app uses those two as a **text color**, and measured that way they do not pass:

| As text, in light    | On the background | On the sheet | On the accent |
| -------------------- | ----------------- | ------------ | ------------- |
| Failure `#d03b3b`    | 4.56              | 4.80         | **4.33**      |
| Warning `#fab219`    | **1.74**          | **1.83**     | **1.65**      |
| Fall `#b42a2a`       | 6.03              | 6.35         | 5.73          |
| Dark amber `#7b5600` | 6.28              | 6.62         | 5.96          |

That is why, in light, `danger` takes the red of the fall and `warning` a dark amber of the same tone. In
dark `danger` is `#f08080` (that of failure, `#e66767`, gave 4.45 on the accent) and `warning` stays
at `#fab219`, which there gives 9.49. The icon colors of the base (failure and warning) are left for when
the controls have an icon with a color of its own.

### 5. The accent is the veil

In the app `accent` is the background of what is under the cursor or selected, not a brand color.
It takes the veil of the base, already mixed. The blue of the switch that is on belongs to the controls.

### 6. Edge and veil go mixed

In the base they are transparent. The theme admits transparency, but the contrast test measures
opaque colors, and a transparent color gives a different result according to what it falls on. They go
mixed: `border` on the sheet, `muted` on the background, `accent` on the sheet.

### 7. The typeface

The factory one is that of the system: `system-ui, -apple-system, Segoe UI, sans-serif`. It goes without quotes
because with `"Segoe UI"` the name arrived cut at the chart canvas (the test that
all that is drawn comes out of the theme found it).

The Outfit file **keeps being loaded**: a converted theme that had not chosen a typeface keeps
Outfit, which was its own. Loading it only when the theme asks for it is left open.

### 8. The tooltip of a chart lets the tap through

The tooltip is drawn on the same canvas as the chart, over the points, and its size depends on
the typeface. With the system typeface it ended up covering the point beside: on a phone, a tap on
that point selected the whole category instead of the point (ADR 0205). It was not a problem of the new
typeface but of the tooltip, which with any typeface could cover a point. Now it does not receive the tap. The
walk `series-clic-telefono` found it and watches it: with the previous typeface it passed and with the
system one not, with the tap on the same place.

### 9. The raw scale

`colorPrimitives` becomes the scale of the base: neutrals, blue, red and the series colors. The
measures (radius, type, heights) are still those of Tinta: they belong to another change, which touches the same
file.

## What was measured

- The 24 pairs of text on background that the app uses give 4.5:1 or more in light and in dark.
- For six version 2 themes with different changes (a color, a setting, radius and typeface, a
  color others followed, a chart color, the title typeface), the converted theme gives the
  same values it gave over Tinta, token by token.
- The frozen copies of versions 1 and 2 did not change; 3 and its converted examples were
  written (`packages/core/schemas`, `packages/core/fixtures/theme`).
- With an absurd theme, all that the charts draw comes out of the theme (`packages/charts`).
- `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` green.
- Walks: 188 of 190 pass in the working copy. The two that do not:
  - `conexiones.spec.ts` ("crear, probar, editar y eliminar una conexión"): it passed in the first
    run of this branch and failed from the second on, always in the connection test, in code
    that this change does not touch. It was not checked in main or in a clean environment.
  - `error-sin-atrapar.spec.ts` ("una acción del servidor que lee la sesión"): it fails sometimes, because of
    an inline style the content policy blocks on `/account`. It passed in two full
    runs and in four repetitions in a row, and failed in another two runs.

## What was not tested

- The app brought up and used by hand with the new theme: the screenshots of the walks were looked at
  (`docs/brand/rediseno/aplicado/726/`), not a session of use.
- The 96 saved component screenshots all changed; two were looked at (buttons in light and
  table in dark), not the 96.
- A real workspace with a saved theme: the conversion was tested with example documents.
- That a version 2 theme with transparency of its own looks the same: the conversion copies the value
  as is, but there is no example.

## Note of 28-Dec-2026

A converted theme is no longer saved whole: it saves its changes and the number of its factory theme. It looks
the same. See [ADR 0276](0276-a-saved-theme-remembers-its-factory-theme.md).
