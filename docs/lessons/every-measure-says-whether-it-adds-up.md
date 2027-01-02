# Every measure says whether it adds up, wherever it comes from

Date: 2027-01-02

**What happened.** A curve of the sales of a month, over a data model, said «$266.3 M, +18,098.6 %» in its title. It was
the last day against a holiday of the year before; the month was $10,982 M, +9.5 %. The same curve over a table said the
total. It was seen building a whole page from the screen with a model of nine tables.

**Cause.** A widget adds up its rows only if their column says how it is calculated (`agg`). Over a model the server said it only of
the columns a chart brings on its own, and not of the measures the model declares, because it was thought of as a way
of telling two names apart. So no widget could add up a measure of a model, and none said why. A test fixed it that way.

**Since then.** Every measure says how it is put together. What is a photo of each date (a stock, a balance) says it in a
field of its own, `perDate`, so a widget that does not know about photos never adds up the stock of 31 days. It was
looked for in the other places that read `agg`: the table, the map of colors, the ranking, the goal and the stacked
bars now give a total of a sum of the model, and no longer add up an average of the model as if it were one.

**Guarded by.** `apps/web/src/server/model-query.test.ts` and `packages/widgets-kit/src/series.test.ts`.
