# 0287. Each source says how many values a query accepts

Phase and task: F1b · 3

Date: 2026-12-28. Status: the contract field is approved; the rest is proposed. Completes [ADR
0030](0030-query-parser.md).

## Context

A query could carry up to 10,000 values, the same cap for every source. SQL Server accepts 2,100 per
request: with more, the query reached the source and came back with an error of its own.

## Decision

**An optional field of the dialect, `maxParameters`.** The engine uses the lower of that number and
its own 10,000. A connector that does not declare it stays the same, so the contract version does not
change. SQL Server declares **2,098**: the driver spends two parameters on sending the query. Against
the server, the query runs with 2,098 and fails with 2,099.

It applies to everything the engine writes: the author's query, the filters, the formulas and the
row-level permissions. Depending on where they do not fit:

- **In the query or its filters:** the usual message, "too many values for a single query".
- **In the row-level permissions of the first read:** the source delivers the rows and the app applies
  the permissions, as it already did above 10,000. Nobody receives extra rows.
- **In the row for the rest**, which sends back the groups already shown: the message says the rest
  cannot be counted in the source. Before, it would have been a message about parameters the person
  never wrote.

## What is assumed, and what happens if it is wrong

- **That the connector declares the right number.** If it declares too many, the source rejects a large
  query with its own error, as before; if too few, the message appears earlier than needed. No data is
  ever lost or changed.

## Alternatives

- **Split the query into several.** Rejected: the results have to be put back together, and a sum or an
  average of parts is not always that of the whole.
- **Lower the general cap to 2,098.** Rejected: it takes away something that works today in the other
  sources.
