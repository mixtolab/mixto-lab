# Write once what several drawings decide

Date: 2027-01-02

**What happened.** In a donut with each part in the whole of its color, the part that was chosen was left
paler than the rest. In the 100 % bar and in the treemap, with the same option, it was not.

**Cause.** How strong the color of a part is was written in each of the three. It was put right in the
second one and carried to the third, and nobody went back to the first. No check drew a chosen part with
that option.

**Since then.** What decides a color, a figure or a word for the three goes in
`@mixto/widgets-kit/parts` ([ADR 0440](../adr/0440-what-draws-parts-is-in-one-place.md)), and a widget only
draws its shape. Something put right in one of them is looked for in the others before it is called done.

**Guarded by.** "make stronger what is chosen, and never paler than the rest" in
`packages/widgets-kit/src/parts/paint.test.ts`, and "marks the part the page is filtered by, and says it
in the middle" in `packages/widget-donut/src/component.test.tsx`.
