# 0304. A page with sample data

Phase and task: The team, 29-Dec

- State: accepted
- Date: 2026-12-29

## Context

A new workspace opens empty. To see a chart, a person has to connect a source, write a query and build
a page. Whoever is only finding out what the product does leaves before that.

## Options

1. **A video or a guided tour.** It shows, but the person touches nothing of their own.
2. **Sample data in every new workspace.** Nobody asked for it, and in a serious workspace someone has
   to delete it.
3. **A page that is only a drawing, outside the engine.** It is quick, and teaches things that later
   do not work the same way.
4. **A button in the home that creates a real page over an invented file.**

## Decision

Option 4: «See it with sample data».

- **It is offered only while the workspace has no pages**, to whoever can connect sources, write
  queries and edit pages, and only if the file connector is installed.
- **Nothing is special afterwards.** It creates a file connection, a dataset and a published page with the
  same services, permissions, checks and audit as a person. They are edited and deleted like any other.
- **All or nothing.** If a step fails, what was created is deleted.
- **It touches nothing of the person.** If a name is taken, the sample takes another one. Its table is called
  `sample_sales` and not `sales`, because the name of a table is unique in the workspace.
- **The data is made in code and always comes out the same** for the same day, currency and language. The
  company, its stores and its products are invented.
- **The dates are fixed when it is created**: 64 whole weeks up to the last one that ended. The page opens on the
  last twelve, compared with the twelve before.

Making the page showed two faults that were not of the sample, and they are fixed here: on a phone, a long
amount with its bar and its change went past the edge of its card in the table; and on a narrow chart
with sideways bars, the amounts of the axis were written one over another.

What the page shows was redrawn in ADR 0311; the rest of this decision stands.

## What is missing

- The sample does not move forward: months later it still shows the weeks before it was created.
- With `QUERY_MAX_ROWS` under some 4,000 rows, the page is drawn but it cannot compare periods. Under
  48 rows, four stores by twelve weeks, its table of stores and its last week are not drawn either.
