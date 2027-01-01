# 0390. A page has measures of its own over a model

Date: 2026-12-31. Status: accepted. Follows ADR 0284 (the formula editor), ADR 0366 (the data is always beside
the page) and ADR 0368 (a chart uses any column of its model). The document of a page goes to version 8.

## Context

When the figure somebody needed was not in the list, they had to leave the page: open the model in another
screen, write the measure, publish it and come back. Whoever could not change the model could not have it at
all. And what they wrote named its data as the model keeps it (`[rain_mm]`), not as the list calls it (`Rain`).

A page that reads tables on their own already had formulas, but each one belonged to one chart. With a model,
none.

## Options for where it is kept

1. **Always in the model.** One place for each definition. But whoever is trying a figure for one page changes
   what every page offers, and whoever cannot publish the model is left out.
2. **In each chart that uses it**, as with tables on their own. The same formula in three charts is three
   definitions that drift apart.
3. **In the page**, with a name, and any chart of the page can use it. Whoever may change the model can leave
   it there for every page.

## Decision

Option 3.

- **The page declares it** (`measures`), over one of its models. It can use the measures of the model and
  others of the page. The question of a chart takes with it only those it uses, and the engine calculates them
  with the same rules as those of the model: levels, joins, dates and permissions.
- **Its internal name starts with `_`.** No measure of a model can be called that, so a model that grows never
  takes the place of what a page wrote.
- **It is offered like those of the model**: in the list, in each chart, in the map, with its figure. The card
  of that piece of data says that it is only on this page, and changes it there.
- **It is written beside the page, without leaving it.** While it is open, touching the list writes in the
  formula, and what is touched is written as that place asks: a number where a figure is missing goes with its
  usual calculation, and alone where one is already being calculated. Beside it, what it gives with the data
  of today and how it goes over time. Escape keeps what was written; Cancel leaves it.
- **It is read and written with the names people see.** What is kept is the internal name, so renaming a
  column breaks no formula. A name that two things share goes with its table. What nobody sees does not take a
  name away: that the model calls a measure `rain` inside does not stop a column from being `[Rain]`.
- **It starts from an example that can be calculated**, not from an empty box: an average, one divided by
  another, how many different, and how many match. They come from the model that is open, and only those that
  pass its rules are offered.
- **To everyone, with permission.** Whoever may publish the model can leave it there: it is one more version
  of the model, with its author, and it can be gone back from. It goes with the measures of the page that it
  uses, and the charts of the page go on with the one of the model. Before, it says how many other pages use
  that model.
- **It is published without going through a draft.** Somebody else's unfinished changes to the model are not
  published with it, nor lost: it is added over what is published.

## Consequences

- The pages of version 7 are read as before; on saving they go to version 8 with no measures.
- A measure of the page that something uses cannot be removed, and it says what uses it.
- A protected column cannot be in one: nobody sees it on the pages.
- There is no period to compare with in one: it gives the same in every chart. Comparing is of each chart.
- Without a model, formulas are still of each chart.
- A measure that already is in the model is changed in the model: it is of every page.
- A page that names the same model twice, which only happens by hand, can put a measure of one name in a chart
  of the other. The check on saving says so.
