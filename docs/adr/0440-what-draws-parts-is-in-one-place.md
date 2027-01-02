# 0440. What draws the parts of something is in one place

Date: 2027-01-02. Status: accepted. It moves what [ADR 0405](0405-a-donut-says-what-moved-it.md) kept beside the
donut to the piece the widgets share ([ADR 0184](0184-what-widgets-share.md)).

## Context

The donut, the 100 % bars and the treemap answer the same question with another shape: how much each part is, and what moved the
whole. What is not the shape (how the parts are read, said, painted, measured, pointed at and configured) was written once,
inside the donut. A widget cannot depend on another one, so the other two would have needed a copy, and a fix in one of the three
would not have reached the others.

## Decision

- **It moves to `@mixto/widgets-kit/parts/`, and the donut uses it from there.** Nothing is left behind in the donut but its circle:
  the hoop, its middle, how it shares the cell with its table, and what is inside each part, which only it says.
- **What happens when somebody looks at them is there too** (`parts/view`): what is pointed at and its card, what is chosen and
  sent to the page, what is said in the title and what it lights. A widget draws its shape with the marks that say which part is
  where (`data-part`, `data-inner`, `data-whole`), and the rest follows from them.
- **The options of the parts and those of their list go apart.** Not every shape has a list, and a control that does nothing is not
  offered.
- **The kit does not know the language.** It says which texts it needs (`PartsWords`), and each widget gives them in the language of
  whoever looks.
- **It knows nothing of what the data is about**: a part is a value of a dimension, or a measure.

## Consequences

- A change here is a change of the three. Their tests run together: `parts/` has its own, and each widget those of its shape.
- The helpers of those tests are there too (`parts/testing`), so that the three are tested with the same data. They bring
  `next-intl` to the kit, only for its tests.
