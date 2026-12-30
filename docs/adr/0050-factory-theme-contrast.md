# 0050. Contrast of the factory theme

Phase and task: F1

Date: 2026-11-19. Status: accepted, reviewed (F1-1 boundary). Fix (finding 1 of the internal log).
Anything marked as a proposal was not requested by the plan.

## What was happening

The measurement at the close of F0 (the internal log) found three pairs of the factory
theme (`defaultThemeTokensV1` in `packages/core/src/theme.ts`) below the minimum contrast ratio
of 4.5 (WCAG AA for normal text):

- Light, `mutedForeground` (`#71717a`) on `muted` (`#f4f4f5`): **4.40**.
- Dark, `primaryForeground` (`#ffffff`) on `primary` (`#3b82f6`): **3.68**.
- Dark, `dangerForeground` (`#ffffff`) on `danger` (`#ef4444`): **3.76**.

When reviewing where the app uses each theme color as text in `apps/web/src/`, more pairs under 4.5
appeared:

- `text-warning` and `text-success` are used as text on `background` and `surface` (for example in
  `connection-form.tsx`, `cache-policy-form.tsx`, `catalog-explorer.tsx`, `loaded-tables.tsx`,
  `query-limits-form.tsx`, `general-form.tsx`, `files-panel.tsx`, `test-result.tsx` and
  `connections/[id]/page.tsx`). In light mode they were between **3.05 and 3.30**.
- In `apps/web/src/app/w/[slug]/connections/page.tsx` (lines 54 and 67), each connection's link
  applies `hover:bg-accent` and contains `text-success`, `text-danger` and `text-muted-foreground`. With
  the original values, `danger` on `accent` was at **4.39** in light and **3.96** in dark
  (and `success` on `accent` at **3.00** in light).
- On the other hand, `text-primary` is only used on `background` and `surface` (`datasets/page.tsx:128`
  in the table body and `nav-links.tsx:57` in the phone's bottom bar): no screen puts it on `bg-muted`
  or on `bg-accent`.

Besides, there was no automated test measuring the contrast of the factory theme's pairs,
so a color change could break the threshold again without the check noticing.

## Decision

1. **Fix all the text pairs without touching the main color (`primary`).** The main one (`#2563eb` in
   light, `#3b82f6` in dark) is the brand color and is not changed without a decision from the team. All
   the pairs the app uses clear 4.5 with room to spare by adjusting the text of `mutedForeground`,
   `primaryForeground` and `dangerForeground`, plus the status colors `danger`, `warning` and `success`
   within the same palette:
   - Light, `mutedForeground`: `#71717a` → `#52525b` (7.03 on `muted`/`accent`, 7.41 on
     `surface`, 7.73 on `background`).
   - Light, `danger`: `#dc2626` → `#b91c1c` (6.47 on `background` and with `dangerForeground`, 6.20
     on `surface`, 5.89 on `accent`).
   - Light, `warning`: `#d97706` → `#b45309` (5.02 on `background`, 4.81 on `surface`; the
     border `border-warning` keeps a dark amber visible against both backgrounds).
   - Light, `success`: `#16a34a` → `#15803d` (5.02 on `background`, 4.81 on `surface`, 4.56
     on `accent`).
   - Dark, `primaryForeground`: `#ffffff` → `#09090b` (5.41 on `primary` `#3b82f6`, without touching
     `primary`).
   - Dark, `danger`: `#ef4444` → `#f87171`, and `dangerForeground`: `#ffffff` → `#09090b` (7.19
     with `dangerForeground` and on `background`, 6.40 on `surface`, 5.38 on `accent`).

   | Mode  | Pair                             | Before    | After    |
   | ----- | -------------------------------- | --------- | -------- |
   | Light | `foreground` on `background`     | 17.72     | 17.72    |
   | Light | `foreground` on `surface`        | 16.97     | 16.97    |
   | Light | `foreground` on `muted`          | 16.12     | 16.12    |
   | Light | `surfaceForeground` / `surface`  | 16.97     | 16.97    |
   | Light | `mutedForeground` / `background` | 4.83      | 7.73     |
   | Light | `mutedForeground` / `surface`    | 4.63      | 7.41     |
   | Light | `mutedForeground` / `muted`      | 4.40 (no) | **7.03** |
   | Light | `mutedForeground` / `accent`     | 4.40 (no) | **7.03** |
   | Light | `primaryForeground` / `primary`  | 5.17      | 5.17     |
   | Light | `accentForeground` / `accent`    | 16.12     | 16.12    |
   | Light | `dangerForeground` / `danger`    | 4.83      | 6.47     |
   | Light | `primary` on `background`        | 5.17      | 5.17     |
   | Light | `primary` on `surface`           | 4.95      | 4.95     |
   | Light | `danger` on `background`         | 4.83      | 6.47     |
   | Light | `danger` on `surface`            | 4.63      | 6.20     |
   | Light | `danger` on `accent`             | 4.39 (no) | **5.89** |
   | Light | `warning` on `background`        | 3.19 (no) | **5.02** |
   | Light | `warning` on `surface`           | 3.05 (no) | **4.81** |
   | Light | `success` on `background`        | 3.30 (no) | **5.02** |
   | Light | `success` on `surface`           | 3.16 (no) | **4.81** |
   | Light | `success` on `accent`            | 3.00 (no) | **4.56** |
   | Dark  | `foreground` on `background`     | 19.06     | 19.06    |
   | Dark  | `foreground` on `surface`        | 16.97     | 16.97    |
   | Dark  | `foreground` on `muted`          | 14.27     | 14.27    |
   | Dark  | `surfaceForeground` / `surface`  | 16.97     | 16.97    |
   | Dark  | `mutedForeground` / `background` | 7.76      | 7.76     |
   | Dark  | `mutedForeground` / `surface`    | 6.91      | 6.91     |
   | Dark  | `mutedForeground` / `muted`      | 5.81      | 5.81     |
   | Dark  | `mutedForeground` / `accent`     | 5.81      | 5.81     |
   | Dark  | `primaryForeground` / `primary`  | 3.68 (no) | **5.41** |
   | Dark  | `accentForeground` / `accent`    | 14.27     | 14.27    |
   | Dark  | `dangerForeground` / `danger`    | 3.76 (no) | **7.19** |
   | Dark  | `primary` on `background`        | 5.41      | 5.41     |
   | Dark  | `primary` on `surface`           | 4.82      | 4.82     |
   | Dark  | `danger` on `background`         | 5.29      | 7.19     |
   | Dark  | `danger` on `surface`            | 4.71      | 6.40     |
   | Dark  | `danger` on `accent`             | 3.96 (no) | **5.38** |
   | Dark  | `warning` on `background`        | 9.26      | 9.26     |
   | Dark  | `warning` on `surface`           | 8.25      | 8.25     |
   | Dark  | `success` on `background`        | 8.73      | 8.73     |
   | Dark  | `success` on `surface`           | 7.78      | 7.78     |
   | Dark  | `success` on `accent`            | 6.54      | 6.54     |

2. **Contrast test in `@mixto/core` without new dependencies.** `packages/core/src/theme.test.ts`
   implements the sRGB relative luminance formula (WCAG 2.1, threshold `0,04045`) and that of the contrast
   ratio, validates it against pairs of known ratio (black/white = 21, equal = 1, `#767676` and
   `#777777` on white, pure red and blue, and rejection of translucent or non-hexadecimal colors),
   checks that each `*Foreground` token of `THEME_COLOR_TOKENS` is covered on its background `X`
   (**proposal**), and fails if any of the 42 pairs (21 in light, 21 in dark) goes below 4.5.

3. **No schema version change or data migration for saved themes.** The schema of the
   `theme` document (`v1`) does not change; only the default values in code change.
   - When the first start is completed (`apps/web/src/server/setup.ts`), the app calls
     `ensureDefaultTheme` (`packages/db/src/seed.ts`), which saves in the `theme` table a serialized
     copy of `defaultThemeTokensV1` for the space. When serving screens, `apps/web/src/server/theme.ts`
     reads that row from the database and only falls back to `defaultThemeTokensV1` if there is no row
     or it cannot be read.
   - Therefore, **an installation that had already saved the previous factory theme in its database
     would keep the old colors**, because the app does not yet distinguish whether that row is still
     equal to the factory theme or whether the administrator customized it, and overwriting it blindly
     would overwrite the customer's changes.
   - Today there are no installations outside the tests (each test creates a clean database that seeds the
     new theme), so a data migration is not needed now.

## For the tasks that follow

- When real installations exist and the definitive brand and design palette arrives (D1/D2), or before
  changing the factory theme again on already deployed spaces, define how to detect an unmodified
  factory theme (or offer an action to reset it) so it can be updated without overwriting customized
  themes.
- If a new screen puts `text-primary` on `bg-muted` or `bg-accent` in dark mode (where `#3b82f6` on
  `#27272a` gives 4.05), it must use `bg-surface`/`bg-background` or take the adjustment of the main
  color to the team, and add the pair to `TEXT_BACKGROUND_PAIRS` in `packages/core/src/theme.test.ts`.

## Note of 25-Nov-2026

Since version 2 of the theme, a space saves only what changes relative to the factory one and is seeded
without differences, so a change of the factory one reaches the themes that did not override it. The
factory theme is now `factoryTheme`; `defaultThemeTokensV1` was left as the fixed snapshot of version 1.
The measured pairs include the chart ones. This ADR's colors did not change: ADR 0141.

## Note of 25-Nov-2026

The factory theme colors of this ADR are no longer in force: they are Tinta's, in which `primary` is the
text ink. The rule of 4.5 and its test stay the same. The pair that here was at 4.05 (`primary` on
`muted` in dark) changed with them. See [ADR 0149](0149-tinta-factory-theme.md).
