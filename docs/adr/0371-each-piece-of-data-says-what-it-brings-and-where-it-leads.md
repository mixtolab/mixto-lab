# 0371. Each piece of data says what it brings and where it leads

Date: 2026-12-31. Status: accepted. Follows ADR 0388 (the data is always beside the page) and ADR 0368 (a
chart uses any column of its model). It adds a kept answer to the query engine (ADR 0359) and changes no
saved page.

## Context

The list beside the page had names and types. To know whether `rain` goes from 0 to 6 or is always zero,
whether `zone` has three values or three thousand, or what a measure gives today, one had to put it in a
chart. And of a figure already drawn, the page did not say which table it came from nor who else uses it:
that was in the model, another screen, without the charts of the page.

## Options for what a column brings

1. **Ask the source each time the editor is opened.** Always up to date, and each opening pays for reading
   whole tables: in a source that charges, somebody else's money for looking at a list.
2. **Take it from the statistics of each engine.** Free, but not every engine has them, they are estimates,
   and they do not know who is looking: they would tell the range of a protected column.
3. **Work it out when the table is published.** One reading, and from then on it is about data that has
   changed.
4. **Work it out once for each reading and keep it**, with the same key as any other answer.

## Decision

Option 4, and a map of the page.

- **One summary for each reading of a table.** For each column its range, how many different values there
  are and which repeat the most, asked in one question of up to 60 columns. It is kept with what identifies
  the reading: the version, the copy or the state of the source, and what that person can see. Without a
  new reading it is not worked out again; with an old source it is, once a day.
- **It goes through the same door as a chart.** It is asked with the actor of whoever looks: with fewer
  rows, their range and not that of everybody. A protected column is not in the answer.
- **Nobody asked for it, so it does not cost.** From a source that charges, only what is kept arrives. A
  table that does not fit in one reading says so. In both cases the card offers to read it.
- **The figures of the measures are kept ten minutes**, and not a day: they are beside charts that read the
  same, and two figures of the same thing that differ take away the trust in both.
- **The page has a third view, its model**: the tables, what is measured in them and, at the end, the charts
  of this page. It is the map of the model (ADR 0360) with other readers, and it is only to look at. What is
  chosen lights its way, on the map and in the list. Over it, how it comes out, what it gives and the link to
  where it is changed.
- **What the page uses goes first.** In a model with forty tables, where a figure comes from is not looked
  for among those the page does not touch.
- **What a chart reads without a measure has its own line**: what it separates or filters by, and the columns
  it adds up on its own. It goes over the cards and is only drawn for what is chosen: crossing the measures it
  looks like coming out of one.
- **Without a model it is the same**, from the tables the page reads to its charts.

## Consequences

- Opening the editor reads the tables in sight once, two at a time and after the charts. What is known stays
  in sight while it is read again, also on saving.
- A column that is only in a table that asks for a value says nothing until it is used.
- The names that repeat the most are not asked of a table that does not fit in one reading: it would be one
  more question for each column.
- Whoever edits a page sees which other pages use its model, with the rule there was: one they cannot see is
  not named.
- The map of a model with many tables is long. It is not folded nor searched yet; the list beside it is.
