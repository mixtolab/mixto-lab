# 0369. An empty page starts with charts of its data

Date: 2026-12-31. Status: accepted. Follows ADR 0368: with every column at hand, the first thing missing
was knowing where to start. It adds a declaration to the chart types (ADR 0150) and none to the page.

## Context

An empty page said «Tap something in the list or drag it here». Whoever opens it for the first time does
not know yet what the data have, nor which chart suits them, and that is what the page is for.

## Options

1. **Templates by subject** (sales, visits, stock). They only serve whoever has that subject, and this
   application is for any data.
2. **A list of types to choose from, with a drawn example.** It says what a chart looks like, not what the
   data say.
3. **Charts already drawn with the data beside the page**, chosen by the shape of the columns: a date, a
   name, a figure.
4. **Ask a model of language.** It needs a key, costs on every opening and is not the same twice.

## Decision

Option 3.

- **Each type says which question it answers**, in `starts` of its version: `over_time`, `by_name`,
  `crossed`, `share`, `detail` or `figure`. The editor names no type: one installed tomorrow is proposed
  without changing the editor. On registering a type it is checked that what the question brings fills
  what the type cannot be without. `options` are the ones it starts with: bars from the largest, a table
  without its search box.
- **The data go in by their shape, never by their name.** What the model declares goes first, then the
  columns of its tables. What is averaged is not shown as parts of a total; what does not join is not
  crossed. Up to six, each question once before repeating any. Of several tables on their own, the one
  that was opened, or the one with most to say.
- **What the data say when they arrive counts.** One value to compare, too many to tell apart, a figure
  that is always zero, names that are all the same or a line so restless that it is seen as a stain: that
  chart leaves its place to another, and the others do not move. A date is cut coarser or finer. At most eighteen are read to find six.
- **They are the page, not a picture of it.** They are asked for like a page being written (ADR 0329), with
  the permissions of whoever looks. A click leaves that chart in the page, and it can be undone.
- **Nobody asked for them, so they do not cost.** The request says `unasked` (ADR 0359): from a source that
  charges for each reading only what is already kept arrives. The rest show their type and «Drawn when you
  choose it».
- **The same question orders the types** when a piece of data is touched: a date offers first the line, a
  name the bars.

A table on its own can also count a text, which before was only offered for numbers: it is what lets a
table without figures say something.

## Consequences

- An empty page reads the data of the workspace on opening. In a source that does not charge they are up
  to eighteen questions to one table or model, which share their reading.
- A type without `starts` is not proposed, and is still offered after the others on touching a piece of
  data.
- `starts` is not part of the frozen contract of a version: it changes what is proposed and no saved page.
