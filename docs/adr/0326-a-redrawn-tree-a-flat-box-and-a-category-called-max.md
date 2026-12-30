# 0326. A redrawn tree, a flat box and a category called `max`

Date: 2026-12-30. Status: accepted. Fix. It extends the patch of [ADR
0218](0218-text-is-never-a-key-in-the-chart-library.md). Part of issue #18.

## What was happening

Three defects of the chart library (`echarts` 6.1.0), each reproduced on `main` through the chart
layer:

- **A tree drawn again crashed** (`TypeError` on `__edge`) when a node with children was renamed.
  The view keeps nodes by name. On removing one without animation, it dropped the element and then
  looked for it to remove its edges. The same order left edges drawn over, or missing, after other
  changes (a leaf removed or renamed, parent and child swapped), also with animation, without any
  error.
- **A tree or a flow chart in a box without width or height crashed.** A view flattened to nothing
  has no inverse matrix, and the `null` was copied as if it were one (`coord/View.js`).
- **A band or an annotation on a category called `min`, `max`, `average` or `median`** went to
  another category: the library computes with those words wherever a mark gives a coordinate. ADR
  0218 had left it open.

## What was considered

- **Fixing them in the layer.** For the tree, clearing the chart before each redraw loses the
  animation between drawings. For the box, holding the drawing back until it has a size changes when
  every chart is drawn. For the marks, giving the category by its place (what ADR 0218 foresaw)
  needs the list of categories, which the layer does not have when they come from the data, and a
  mark on a name that is not a category would still be computed.
- **Patching where each one is born.** It is what is done.

## Decision

In `patches/echarts@6.1.0.patch`:

1. `chart/tree/TreeView.js`: what goes is removed before anything is drawn; the edges are removed
   while their nodes still have their elements, and whoever owned one forgets it, so a node that
   stays draws a new one; a node that no longer takes an edge (now the root, or without children)
   drops the one it had; a curve edge of the parent is not removed with its only child.
2. `coord/View.js`: a matrix without inverse leaves the last inverse.
3. `component/marker/markerHelper.js`: on a category axis a coordinate is not computed. A word that
   names no category draws nothing, like any other such word.

The tests compare a redrawn tree with a first drawing of the same data (`tree-redraw.test.ts`), draw
every series type in a box without size and then with one (`flat-box.test.ts`), and compare a mark
on a category by its name with the same mark by its place (`category-marks.test.ts`).

## What remains

- A treemap first drawn in a box without size shows one name less in its breadcrumb once it has one.
  It does not crash and is not fixed here.
- No widget draws a tree or a flow yet: both are series types of the layer.
