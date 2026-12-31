# Refuse on saving what can never be drawn

Date: 2026-12-31

**What happened.** A declarative chart with more layers than columns, or a stack of different
classes, was published without a warning. Everyone who opened the page found an error in its cell.

**Cause.** The rules that need more than one option lived only in the code that draws: the widget
contract had nowhere to declare them.

**Since then.** A widget type declares them in `check`, and the page check runs it (ADR 0346). A new
rule of drawing goes in the function that both ask.

**Guarded by.** `packages/widget-declarative-chart/src/save.test.ts`, that fails with the old mistake.
