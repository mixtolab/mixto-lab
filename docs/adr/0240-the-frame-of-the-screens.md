# 0240. The shell of the screens

Phase and task: The team, 26-Dec

Date: 26-Dec-2026. Status: in force.

## Context

ADR 0222 changed colors, type and measures, but the screens were still built the same. The team asked for
a new structure: frame, cards, tables and spaces.

## Decision

- **Frame.** A 252 px sidebar with the workspace at the top, the sections in groups, the published
  pages and, at the bottom, Settings and the account. A top bar with the path, "Buscar o ir a" (Ctrl K) and
  "Nuevo". The content does not go past 1160 px. On the phone, the top
  bar carries the workspace, the search box and the account. The header goes outside `<main>`, and what
  stays at the top on scrolling (the fixed tabs) is put below it (`--mx-sticky-top`).
- **Common pieces** in `apps/web/src/components`: `PageHeader`, `Panel`, `StatStrip`,
  `StatusChip` and `PageTile`. A new screen is built with them.
- **Search box and "Nuevo"** offer only what the role allows; the screen they lead to
  checks the permission again.
- **Color of a page.** It comes from its address and the chart palette of the theme: it is not saved.
- **Veil of a dialog.** It darkens with a brightness filter, without color: with the text color, in
  dark mode it lightened the screen.
- **Grid of a page** (for the examples and for what is added): each row adds up to the twelve
  columns and its pieces have the same height. Figures of 3, 4 or 6 columns, low; charts of 6 and 6
  or of 8 and 4; tables of 12. It is not a rule of the document: whoever edits can put something else.

## Consequences

No saved document or the database changes. The reference screenshots of whole screens
are taken again on the Mac.

## The screens that were missing (28-Dec-2026)

Sign in and the other screens without a workspace, the account, the connection, the new connection, the dataset and the
new dataset were still built as before. Now they use the same pieces:

- **`PageHeader` says where one goes back to** (`back`) and carries the icon of what is looked at (`icon`). The
  way back always goes above the title, also in models and in the page editor, which
  each wrote it in their own way.
- **`FormPanel`** is the card of a form or of a setting. It is not a named region, like
  `Panel`: a connection has seven, and that name got confused with that of the fields for whoever uses
  a screen reader.
- **The connection** goes in two columns from 1280 px: on the left its data, the test, the catalog
  and the limits; on the right the cache, what agents receive and delete.
- **The screens without a workspace** put the card over the color of the theme's sidebar.
- **A single button.** `state-panel.tsx` had its own copy of the button classes; now they are
  those of `@mixto/ui`, and the difference on hovering over a disabled one is removed. The danger one
  was copied in five more screens; a rule of `ui-rules.test.ts` does not let them be copied again.
- **The width that rules is that of the card, not that of the window**, when a piece can go in a
  narrow column: what agents receive and the header are laid out according to the room they have.
- **Typing does not move the screen.** With width, the actions always go beside the title, and the
  draft notice keeps the place of its longest text (`reserve` of `StatusChip`).
