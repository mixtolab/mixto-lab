# 0222. The design system: factory values

Phase and task: Design

Date: 2026-12-26. Status: accepted. It changes the values of
[ADR 0198](0198-redesign-of-the-page-and-its-widgets.md) and the type of
[ADR 0213](0213-the-factory-theme-moves-to-the-new-base.md). It changes a saved schema: the theme
goes up to version 4.

## What was happening

The team asked to redo the design system thoroughly using as a guide for layout, cards and tables
a project with an MIT license, cited in `NOTICE`, with charts of our own. It approved the sample on 26-Dec-2026. This ADR is the first delivery:
colors, type, corners and text scale. The controls and the cards, the tables and the charts
come in following deliveries.

## Decision

### 1. The guide, with its license

The guide is published with an MIT license. The repo rule is to write Mixto Lab from scratch and not copy the design
of another product; the team decided this exception. Design values are taken (the family of
warm neutrals, the corners, the type scale and the way of arranging a screen). No code is
copied, nor its brand, its texts or its logo. The Mixto Lab logo does not change. The license notice is
in `apps/web/src/licenses` and travels in the image, in `licenses`.

### 2. The new values

- **Colors**: sheet and cards in white, warm neutrals, an indigo accent, and chart palettes of
  our own. Cards are separated from the sheet by their border. What was marked on hovering with
  the card color moves to use `accent`, which is indeed seen on white.
- **Type**: Geist and Geist Mono, with OFL license, the files of the `geist` 1.10.0 package, served
  from the app. Only the text one is preloaded.
- **Corners**: 6 on a control, 9 on a sheet and 3 on a data mark.
- **Text scale**: page title 23, figure 28, main figure 44. Figures weigh 600.

### 3. The border of a field is a separate color

Version 4 of the theme adds `inputBorder`. The edge of a card is soft on purpose; the border of
a field has to be told apart from the background with 3 to 1, and a test requires it. Fields, checkboxes and
switches use it.

### 4. The sidebar has its colors

In the sample the sidebar is warm gray and the section one is in, a white piece with an
edge (in dark, deeper than the sheet, and the section, of the color of a card). Version 4 adds
`sidebar`, `sidebarActive` and `sidebarActiveBorder`. They are theme colors and not component ones because
a converted theme has to be able to keep its bar as it was.

### 5. The conversion from 3 to 4 follows the rule of ADR 0213

A theme without any change moves to the new design. A theme with some change keeps whole the look
it had: it is completed with the base of ADR 0198, which stays as a frozen snapshot in `factoryThemeV3`, and
everything is saved. Its field border takes that of the edge, its sidebar that of the card and the chosen
section the accent, without an edge of its own: it is what did each of those jobs.

What is not in the theme (the text scale, the weight of figures and the component measures)
changes for everyone, also for a converted theme.

### 6. Outfit stops being preloaded

Outfit is left only for the themes converted from Tinta that name it. Preloading it made
everyone download it without using it.

## Consequences

- With a theme that names Outfit, the first visit of a browser may be seen with the fallback
  type; from the second it has it.
- The agnosticism rule admits the folder `apps/web/src/fonts/geist`: the license notice of
  the type names a platform as holder of the copyright and has to travel as is.
- The reference screenshots of the walks all change and have to be taken again.
