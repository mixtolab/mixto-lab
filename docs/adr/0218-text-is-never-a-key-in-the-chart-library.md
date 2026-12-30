# 0218. A text is never the key of an ordinary object in the chart library

Phase and task: Fix

Date: 2026-11-30. Status: accepted, reviewed. Fix (security). It extends ADR 0142 ("The chart
layer") and 0076 ("Watched override in the workspace").

## What was happening

The chart library (`echarts` 6.1.0 and its drawing engine `zrender` 6.1.0) keeps things in
ordinary objects (`{}`) with a text of the person or of the data as key. A text that is called
like a key of `Object.prototype` does harm. Measured in Node with the library alone, with each one of
the 12 own keys of `Object.prototype` in 24 text places (288 cases, one process per case),
and in Chromium with the probe of the review:

- **The width of each drawn text** is kept in `zrender/lib/core/LRU.js` (`_map = {}`), with the
  text as key. With `__proto__`, the entry is `Object.prototype` and it writes `prev` and `next` to it:
  from then on every object of the tab inherits them. With `constructor` or `toString`, it writes them to the
  function. It happens with every text that is drawn: name of series, of axis, of data, of node, a
  category that comes in the data, the label of a mark. 194 of the first 264 cases
  contaminated.
- **The color by name** (`echarts/lib/model/mixin/palette.js`) calls `.hasOwnProperty` on its
  dictionary: a name `hasOwnProperty` steps on it and the drawing fails with `TypeError`.
- **The bar stacks** (`echarts/lib/layout/barGrid.js`): `stack: "constructor"` takes the function
  `Object` for an already seen stack. 6 of 18 pieces were missing, without an error.
- **The engine's `hasOwn` helper** called `own.hasOwnProperty(...)`, and `clone`, `merge` and
  `extend` too: a name `hasOwnProperty` in `legend.selected` made the drawing fail.
- **What only the tests of the layer saw**, already with the above fixed: a value of a box
  called `__proto__` broke the drawing and one called `toString` was left off the scale, because
  the dimensions and their range are kept by name in ordinary objects.
- **Two series with the same name** came out the same color, because the library distributes the palette
  by name. The layer's legend paints by place and said something else.

## What was considered

- **Rejecting those texts in a schema.** It is a patch: the data of a source does not go through any
  schema, and the list of keys depends on the browser.
- **Having the layer pass the library identifiers of its own** and put the text only where it is
  drawn. It does not close the main thing: the library has to receive the text to draw it, and it is on
  measuring it that it contaminates. For series and data names one would besides have to rewrite the tooltip,
  the legend, the labels and the screen reader summary, wrapping more internal pieces.
  For the stacks it would be possible, but with the patch it is not needed: measured, no stack fails.
- **Patching the library where the cause is.** It is what is done.

## Decision

1. **The library goes patched** with `pnpm patch` (`patches/echarts@6.1.0.patch`,
   `patches/zrender@6.1.0.patch`, in `patchedDependencies` of `pnpm-workspace.yaml`). A mechanical
   rule and the changes by hand the tests asked for:
   - **The rule:** every call `x.hasOwnProperty(k)` of the two libraries becomes
     `Object.prototype.hasOwnProperty.call(x, k)`, in everything that can be loaded with `import`
     (`lib/`, `i18n/`, `extension/` and `ssr/client/lib/` of `echarts`, `lib/` of `zrender`). They are 86
     calls (one in a comment); it does not matter whether today the key is fixed or a text: that way no object
     can step on the method. `dist/` (the built packages) and `src/` of `zrender` (the
     TypeScript source code) are not touched: nothing loads them. A test checks that none is left.
   - **By hand, where the key is a text:** the `LRU` dictionary and the color by name become
     `Map`; the stacks and columns of `barGrid.js`, the dimensions of a series (`SeriesData.js`), its
     count of repeated names and the dimensions of an axis (`axisHelper.js`) become
     `Object.create(null)`; the approximate range of a dimension, the data selection
     (`Series.js`), that of the legend (`LegendModel.js`: select, unselect, toggle, all and invert)
     and the notice that the legend changed (`legendAction.js`) read only what is their own and write with
     `defineProperty`. The legend writes in the object the option brings, which may be ordinary: that is
     why it writes with `defineProperty` and the object is not changed for one without a prototype, which a
     `clone` or a `merge` of the engine would leave ordinary again. In the engine, `clone`, `merge` and `extend` leave `__proto__` as an own
     key instead of skipping it (before a `__proto__` series turned off in the legend was drawn), and
     `merge` mixes only into what is the destination's own (it does not go down to an inherited value like `constructor`).
   - In total, 71 files and some 140 lines changed, plus the comments.
   - The files of `patches/` go without line-ending conversion (`-text` in `.gitattributes`):
     they are applied byte for byte on the package, and one file of the package (`i18n/langSV-obj.js`) brings
     carriage returns.
   - The server image copies `patches/` before `pnpm fetch`, which reads them
     (`deploy/server/Dockerfile`); the Dockerfile test requires it for each declared patch.
   - The files of `lib/` are patched, which are those the app and the tests load (the entries
     `echarts/core`, `echarts/charts` and `zrender` with `import`). The built packages of `dist/` not.
2. **Each series takes its color by its place** (`colorSeriesByPlace`, `series-colors.ts`), before the
   library's distribution. The projection of a line no longer achieves it by having the same name: it declares that
   it continues (`projected`) and the layer gives it the color of the series before with its same name. The
   color of each piece of data (a slice, a rectangle) is still by name.
   - It takes all the series, also those the legend turns off from the first drawing: the library
     asks for the color of all. A turned-off one that asked by its name would get mixed with the place
     keys or with another of the same name, and a series that is seen would change color on turning it on.
   - **It changes the color of what is already saved:** a declarative chart saved with two
     series of the same name, without `projected`, showed them in the same color and now shows them in
     different colors, each with that of its place. It is not a change of schema: the document does not
     change, how it is drawn changes. For a series to follow another with its color there is `projected`.
     The widgets do not change: their projection already goes marked (`widgets-kit/src/series.ts`).
3. **The tests walk every text place** of each sample chart of the layer (the 11 series
   types and their declarations: marks, quadrants, projection, waterfall, parts), with each key of
   `Object.prototype`, as a value and as a key: `hostile-text.test.ts` in Node (vector drawing) and
   `hostile-text-browser.test.ts` in Chromium (canvas, with the layer bundled as the
   app loads it). They look that it does not fail, that it touches no global object, that no pieces are missing, that the
   text is seen and that the next drawing comes out the same. Both fail without the patch.
   - Each case is also drawn as a redraw (`handle.setOption` on the chart opened with
     ordinary texts), and with each key a piece of data is selected and unselected by its name and a series is turned off and
     on in the legend by its name (also all and invert). Those fail without the
     patch of `Series.js`, of `legendAction.js` and of `LegendModel.js`.
4. **`check:supply` checks the patches** (`scripts/check-supply.mjs`): each entry of
   `patchedDependencies` is of an exact version and its file is in `patches/`. Before the field
   was not checked and the check rejected it, like any field it does not know.
   - pnpm 10 reads that configuration from two places: `pnpm-workspace.yaml` and the `pnpm` field of the
     root `package.json`. The check applies the same rules to both, and a field it does not know
     fails in both.
   - It rejects `allowUnusedPatches`, `ignorePatchFailures` and `allowNonAppliedPatches` (the old
     name): with them the installation ends with a warning and the library is left without the patch (measured in
     the review). In `.npmrc` pnpm 10.28 does not read them: measured, the installation fails just the same.
5. **The browser test runs in `pnpm test`**: it bundles with `esbuild` and opens Chromium with
   `playwright-core`, both already in the lockfile, now as development dependencies of
   `packages/charts`. Opening the browser is the work the test needs (ADR 0207).
6. **The authors of the library are told** with the report and the rule. When a new version
   brings the fix, the patch is removed; meanwhile, `pnpm install` fails if the version changes and the
   patch does not apply, which is what is wanted.

## What remains

- The widgets reach the library only through the layer (ADR 0142, rule 7 of `check-deps.mjs`), so
  the patch covers them all. Their own counts by category already use `Map`.
- **It is not a complete audit of the library.** A sweep of the code finds some 160 places
  where an ordinary object receives a key that is not fixed. Those of the modules the
  layer registers were checked; most use internal keys (ids, indexes,
  types). Those the tests show and those that are seen with a text as key were fixed. What
  really covers is the test: each text of each sample chart. A text place that
  no sample uses is left untested.
- The modules the layer does not register (maps, graphs, timelines, the `dist/`) were not looked at.
  If one is registered, it comes in with its sample in `fixtures.ts` and is left in `hostile-text.ts` by itself.

## Changes from the review (26-Dec-2026)

- **A band or an annotation on a category of the data was left shifted.** The library looks whether
  the coordinate of a mark is a calculation (`min`, `max`, `average`, `median`) by looking it up in an
  ordinary object (`markerTypeCalculator`, `lib/component/marker/markerHelper.js`). A category
  `constructor` or `toString` hit what is inherited, was taken for a calculation and the mark went to another
  category, without an error. It arrives from the series widgets: their bands by period and their annotations
  use the category the data brings. The dictionary now has no prototype.
- **The test looked at how many pieces there are, not where they end up**, and that is why it did not see it although the sample
  `marks` already had the case. Now it also compares the place and the style of each piece with those of the
  control (`placesOf`), on the first drawing and on redrawing.
- **How what was missing was looked for.** The already patched library was instrumented to note each read
  or write of an ordinary object whose key contains a text of the option, with the samples, the
  variants and 20 more options, through the drawing, the cursor, the tooltip, the selection, the legend, the
  redraw, the theme change and the size change. Outside this case, every key that arrives carries a
  prefix, goes joined to another text or is read as own. And with ordinary texts, 26,321 drawings and tooltips come out equal with and
  without the change.
- **Left open, minor:** a category called `min` or `max` still shifts the band or the
  annotation. There the key is the library's and not `Object.prototype`'s: it is a word it
  reserves for a coordinate. It is closed in the layer, by giving it the place of the category and not its text.
  Closed in the patch instead: [ADR 0326](0326-a-redrawn-tree-a-flat-box-and-a-category-called-max.md).
