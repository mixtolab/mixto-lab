# 0184. What widgets share, in one package: `@mixto/widgets-kit`

Phase and task: Fix

Date: 2026-11-27. Status: accepted, reviewed. Fix (N3), before task 13.
It changes the mold of ADR 0173. It touches no sensitive paths: the change is in `packages/widgets-kit/`
(new), `packages/widget-*/src/`, `packages/core/src/format.ts` (one new function),
`scripts/check-deps*.mjs`, `apps/web/src/app/globals.css`, the texts, the indicator
walks and `pnpm-lock.yaml`.

## What was happening

The three indicator widgets (0173) repeated five files: `choices.ts`, `numbers.ts`,
`figure.tsx`, `delta.tsx` and `spark.ts`. A widget cannot depend on another (`check-deps`, 0166) and
`@mixto/ui` did not bring those pieces, so they were copied and `copies.test.ts` warned if a copy
drifted. Warning does not prevent copying: widgets 13 to 18 were going to copy the same six more times, and a
fix in the numbers had to be made in nine places.

The review also left four minor items in those pieces, which are fixed here, only once.

## Decision

### 1. A package of its own, `@mixto/widgets-kit` (proposed name)

The pieces move to `packages/widgets-kit`. The three widgets declare it and import it; their
copies and `copies.test.ts` are deleted.

**Why not `@mixto/ui`.** What is shared is not only drawing: `numbers.ts` and `spark.ts` read the
result of a widget (`WidgetResult`, `WidgetFormat` of `@mixto/widgets`) and write with the
format function of `@mixto/core`; `choices.ts` are the lists of the options of a widget.
`@mixto/ui` is the design system of the whole app, without data, and did not depend on any package of the
repo (0161; since round 3, only on `@mixto/core/format`, see "Changes from the review", 3). Putting them there added two dependencies to it and gave it a knowledge that is not its own. Besides, each
piece of `@mixto/ui` enters its living catalog (0161), and these only make sense inside a
widget.

**Why that name.** A `packages/widget-<algo>` folder is a widget by rule
(`scripts/connectors-installed.cjs`, 0166): the app would install it as a type and `check-deps` would not
let another widget depend on it. `widgets-kit` follows `source-kit` (what the
connectors share, 0095) and, like `packages/widgets` (the contract), carries no hyphen after `widget`.

**What the dependency rule allows.** A widget can declare `@mixto/widgets-kit` (it is not a
widget or a connector). The package, in turn, does not depend on any widget or connector:
`check-deps` applies to it the same rule as to a widget (`checkManifest`; by any path,
`reachErrors`, "Changes from the review"), and its test is in `scripts/check-deps.test.mjs`.
It depends on `@mixto/core` (only `@mixto/core/format`), `@mixto/widgets` (only types), `@mixto/ui`
(`deltaDirection`, `deltaTone`, `deltaToneWord`) and `react`.

**How it reaches the app.** It need not be declared in `apps/web`: each widget brings it, as the
connectors bring `@mixto/source-kit`. Tailwind does have to read its classes, and its folder does not fit
the pattern of the widgets: `globals.css` adds `@source "../../../../packages/widgets-kit/src"`, and
`apps/web/src/lib/viewer/widget-styles.test.ts` compiles that line over an invented tree.

### 2. What it brings, one entry per piece

| Entry                        | What it is                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| `@mixto/widgets-kit/choices` | The closed lists of the options (`GOOD_WHEN`, `FORMATS`, `ABBREVIATE`, `ACCENTS`) and their reading. |
| `@mixto/widgets-kit/numbers` | Reading numbers and slots, `writers(format)`: the value, the variation and the progress of a target. |
| `@mixto/widgets-kit/figure`  | `Figure`, the highlighted figure with its unit smaller.                                              |
| `@mixto/widgets-kit/delta`   | `Delta`, the variation as text: arrow, percentage, tone word and "vs …".                             |
| `@mixto/widgets-kit/name`    | `PART_NAME`, the class of the name of a part (an indicator, a series).                               |
| `@mixto/widgets-kit/spark`   | The mini chart: points, stroke and ends.                                                             |

One entry per piece, like `@mixto/source-kit`: the definition of a widget (`index.ts`, on the
server) imports only `choices`, without bringing React. The code is that of the copies, without changes
except the four fixes below and that `writers.percent` becomes `writers.progress`.

### 3. The four minor items of the review

**3.1. The arrow and the color say the same as the text.** With 1,000,001 against 1,000,000 the
variation is +0.0001%, which with one decimal is written "0,0 %"; the arrow went up in green and the reader
said "Sube". Now `writers.change` returns the variation **as it is written**:
`roundAsWritten` rounds to the same decimal as the format function and what gives zero is zero. The direction and the
tone come out of there: "Sin cambio", without color. It holds also in points (0.2440001 against 0.244 is
"0,0 pp").

`roundAsWritten` is a new function of `@mixto/core/format`, next to the format function:
only there is `Intl.NumberFormat` used (ADR 0164, `scripts/check-format.mjs`). It asks `Intl` for the
number without a language (`en-US`, Latin digits, without grouping, at most `decimals` decimals) and reads it
again. It is the same rounding the format function writes with: `Intl` with its factory mode
(half, away from zero), which in a percentage shifts the point two places before rounding. Since
two paths decide the rounding, `packages/core/src/format.test.ts` compares them: for 22 values
at the edge of rounding, in `es`, `en` and `ar-EG` (other digits), in percentage and in number, the
text is that of zero if and only if `roundAsWritten` gives zero, and writing the rounded number gives the
same text as the original.

**3.2. "100,0 %" only with the target met.** With 99,996 of 100,000 the gauge wrote "100,0 %"
and the arc did not move to the "good" color. **The rounding rule:** a progress is rounded like every
percentage the widget computes (one decimal, to the nearest), except that **a progress that did not reach
the target is never written "100,0 %"**: the largest value below is written, "99,9 %". That way 74.96%
is still "75,0 %" and 101.47% is still "101,5 %" (the figures already seen do not change), and
"100,0 % or more" always means "target met". `writers.progress` returns the text, the
written fraction (`shown`) and whether it was met (`reached`), together, so that they cannot be separated. The
gauge marks the target with `reached` and its `<meter>` carries the value written with its decimal (99.9, not
100). The card uses the same rule in "… de la meta de …".

Truncating every progress was discarded (101.47% would read "101,4 %"): it fixes the edge, but writes everything
else wrong and does not round like the rest of the percentages of the product.

**3.3. Good or bad is understood without the color.** Before the tone was only said by the color (WCAG 1.4.1):
with "good when going down" and a rise, the arrow went up in red and the reader said "Sube". Now `Delta`
writes beside the percentage, **in sight**, a tone word: "mejor" or "peor" (`better`,
`worse`), in `caption` and in the color of its tone. The screen reader reads it ("Sube +6,2 % mejor vs
176.940") and whoever does not tell colors apart sees it. Without a tone (neither good nor bad, or without change) there is no
word. The keys are `widgets.shared.tone.good` and `.bad`. It is the only visible change of this
fix on the indicators page (point 4).

The `DeltaBadge` badge of `@mixto/ui` had the same failure and is fixed the same way: the pill has
room, so it writes the word in sight after the percentage (`tones`, now mandatory;
in the living catalog, `uiCatalog.delta.good` and `.bad`). Which word goes with each tone lives in a
single place, `deltaToneWord` of `@mixto/ui`, and it is used by the badge and the variation of the common piece.

It was looked for whether another piece says good or bad only with color
(`git grep -n -E 'tone[=:] ?"(success|danger|warning)"|text-(success|danger|warning)\b|bg-(success|danger|warning)|border-(success|danger|warning)|stroke-(success|danger)|fill-(success|danger)'`
in `packages/ui/src`, `packages/charts/src`, `apps/web/src` and the widgets). In `@mixto/charts` there
is none. In `@mixto/ui`, `Notice` carries an icon per tone and its `toneLabel`; `Badge` paints a
text written by whoever uses it; the danger buttons, `DataState` and the invalid fields carry
their text. In the app, the error notices carry their text, and the comparison of versions of a
dataset marks what was added and removed also with `+` and `-`. The arc of the gauge, which moves to
`success` on meeting the target, says it besides with "100,0 %" or more (point 3.2).

**3.4. The long name reads whole.** The name of an indicator of the row carried `truncate`: one
of 60 letters (the cap of the schema) was cut with an ellipsis and there was no way to read it.
Now it uses `PART_NAME` (`min-w-0 break-words text-body text-muted-foreground`): it breaks into
lines, also inside a long word (a column name without spaces), and is never
cut. A `title` was not enough: it is not seen with a finger or with the keyboard. If a name takes two
lines, the figure of that indicator ends up one line lower than those of its neighbors: that was preferred
to hiding the name.

## What is assumed, and what happens if it fails

- **That the format function rounds with the factory mode of `Intl`.** If one day it fixes another
  (`roundingMode`), `roundAsWritten` would round differently and the test that compares them gives red. While
  it is not fixed, the worst is an arrow that does not fit the text in the last decimal; the written
  number does not change and nothing is lost.
- **That the computed percentages carry one decimal** (`COMPUTED_DECIMALS`, ADR 0173). The rule of the
  progress is written over that constant: with two decimals, the largest value below would be 99.99%.

## Caps

- **The writers of `roundAsWritten`** are kept in a map by number of decimals. `Intl` admits
  from 0 to 100, so the map never goes past 101; today two are used (1 and 3).

## How it is checked

- `pnpm turbo run test --filter=@mixto/core --filter=@mixto/widgets-kit --filter=@mixto/widget-kpi-card --filter=@mixto/widget-kpi-row --filter=@mixto/widget-goal-gauge`:
  the rounding compared with the format function (`format.test.ts`),
  the tests of the piece (`numbers.test.ts`, `delta.test.tsx`, `name.test.ts`, `rules.test.ts`) and
  those of the three widgets, with their contract suite. Each minor item has its test in the piece and in the
  widget that showed it, and each one gives red without its fix.
- `node --test scripts/check-deps.test.mjs`: the piece cannot depend on a widget or a
  connector.
- `apps/web/e2e/indicadores.spec.ts` and `indicadores-telefono.spec.ts`: what was there before and, new, that a
  name of 60 letters does not overflow its box and breaks into more than one line, at 1280 and at 390 px.
- `rules.test.ts` of the piece applies the code rules (color, visible text, `style`) to itself and to
  each `packages/widget-*/src`, with its subfolders, and gives red if a widget carries its copy.
- `node --test scripts/check-deps.test.mjs` also covers the indirect path (`reachErrors`).

## For the tasks that follow

### What a new widget takes from the common piece (13 to 18)

It changes the recipe of ADR 0173 ("The recipe for adding a widget"), steps 1 and 3, and design
rule 4:

- **It declares `@mixto/widgets-kit`** in its `package.json` and never copies its files. `@mixto/ui`, only
  if it uses a piece of the design system (a button, a table).
- **The options** come out of `@mixto/widgets-kit/choices`: `GOOD_WHEN`, `FORMATS`, `ABBREVIATE`,
  `ACCENTS` and `ACCENT_STROKE`, `MAX_DECIMALS`, `ValueForm` and `DEFAULT_FORM`, and the reading
  (`option`, `choice`, `flag`, `decimalsOf`, `formOf`). A list only that widget uses goes in its
  `options.ts`; if a second widget uses it, it moves here.
- **Every number** with `writers(format)` of `@mixto/widgets-kit/numbers`: `value` for a figure,
  `of` for a cell with the form of its column, `change` for a variation and `progress` for a
  progress. Never an own `Intl` or a rounding by hand.
- **Every highlighted figure** with `Figure` (`@mixto/widgets-kit/figure`); **every variation** with
  `Delta`, with its `labels` (`widgets.shared.delta.*`) and its `tones` (`widgets.shared.tone.*`);
  **every name of a part** (a series, a column, an indicator) with `PART_NAME`, never with
  `truncate`.
- **A mini chart** with `@mixto/widgets-kit/spark`.
- **It carries no `rules.test.ts`.** The code rules of a widget (without colors, texts or `style`
  written) live only in `packages/widgets-kit/src/rules.test.ts`, which looks at each
  `packages/widget-*/src`: the new widget is covered without copying anything. Its own tests
  (`component.test.tsx`, the contract suite) it does write.

What a new widget needs and the piece does not bring is written in the widget. When a second
widget needs it, it moves to the piece in the same PR, with its test: it is never copied.

### Ideas, not defects

- **A variation without a box in `@mixto/ui`.** If the app needs the variation as text outside a
  widget, `Delta` can move to `@mixto/ui` and the piece export it again.
- **Aligning the figures of the row** when a name takes two lines (a grid with
  subgrid); today the figure goes down with its name.

## Changes from the review

Reviewed by: Opus, high effort (27-Nov-2026). Two serious ones, of maintenance:

1. **The dependency rule only looked at what is declared, with its name.** `checkManifest` sees the
   keys of `package.json` that start with `@mixto/widget-` or `@mixto/connector-`. The piece (or a
   widget) reached a widget or a connector all the same through another package of the repo that
   declared it (`@mixto/widgets-kit` → `@mixto/ui` → `@mixto/widget-…`; nothing prevents `@mixto/ui`
   from declaring it), or by declaring it under another name (`"x": "workspace:@mixto/widget-…@*"`, `npm:`) or by
   its folder (`link:`, `file:`, `workspace:../…`). Today no package does so: the rule would not
   have caught it. **Fix:** `reachErrors` in `scripts/check-deps.mjs`, which `checkRepo` runs
   over all packages: from each widget and from the piece it walks the dependency graph of the
   repo (of the one looked at, everything it declares; of those on the path, what is installed with
   them, without their `devDependencies`), with the real package of each declaration, and gives an error with the
   whole path. Tests in `scripts/check-deps.test.mjs`: one over the list of packages (through
   another package, with another name, by folder, `devDependencies` of the path, cycle) and another over a
   repo on disk with `checkRepo`; both give red without the fix.
2. **The mold said to copy `rules.test.ts`.** The three widgets carried the same copy of the
   code rules (color, visible text, `style`) and the piece added a test that compared the
   copies: the same thing another change calls a patch about `copies.test.ts` ("warning does not prevent copying"), and the
   recipe of this ADR told widgets 13 to 18 to copy it again. **Fix:** the rules
   live only in `packages/widgets-kit/src/rules.test.ts`, which applies them to the piece and to each
   `packages/widget-*/src` (also the test ones, and with their subfolders, which before were not looked at);
   the three copies were deleted. The test gives red if a widget carries its copy again (red with the
   code of the PR: all three) and sees a defect planted in a subfolder. What is assumed: that
   `pnpm test` runs the test of the piece; with `--filter` of a single widget it does not run, and
   the whole suite, the gate and the CI run it.
3. **`DeltaBadge` decided the arrow with the variation without rounding (round 3).** It was the same cause
   as the first minor item: the pill writes "0,0 %" and the arrow and the word said it went up or down.
   The variation of the common piece already decided with the number as it is written (`roundAsWritten`).
   **Fix:** `DeltaBadge` receives `decimals` (the decimals `text` writes the percentage with,
   or `null` if the text brings all of its own, without rounding) and `deltaDirection(change, decimals)`
   decides with `roundAsWritten(change, decimals + 2)`, the same function of `@mixto/core/format` and not
   a copy: the rule lives in a single place. The parameter is mandatory, so that whoever draws the
   badge says with how many decimals it wrote. **Cost:** `@mixto/ui` declares `@mixto/core`
   (`workspace:*`, only the `format` subpackage, without third-party dependencies); `core` imports
   nobody, so there is no cycle, and `pnpm-lock.yaml` adds only that link. What is assumed: that whoever
   passes `decimals` wrote `text` with that same number of decimals; if not, the arrow may
   contradict the text as before, without losing or corrupting data. The new test of
   `packages/ui/src/delta-badge.test.tsx` gives red without the fix ("Sube +1,0 % mejor" where it must
   say "Sin cambio"). The living catalog passes `decimals={null}`: its screenshots do not change.

## Note of 27-Nov-2026: the piece adds the chart and its legend (ADR 0194)

The table of point 2 adds four entries: `chart-tokens`, `chart-theme`, `chart` and `legend`. The
piece now also depends on `@mixto/charts`, and `apps/web` declares it, because the workspace
shell mounts from it the theme of the charts. See
[ADR 0194](0194-charts-inside-a-widget.md).

## Note of 29-Nov-2026: the piece adds the bar and the checkbox menu (ADR 0191)

The table of point 2 adds two more entries: `bar` (`Bar`, `barShare` and `maxAbsOf`, the bar of a
value against the largest of its group, which the table and the ranking list use) and `check-menu`
(`CheckMenu`, the Radix checkbox menu, at the same version as `@mixto/ui`). The piece now
also depends on `@radix-ui/react-dropdown-menu`. See [ADR 0191](0191-table-widgets.md).
