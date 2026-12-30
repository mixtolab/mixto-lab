# 0219. Sales abroad and more destinations in the reference data

Phase and task: Part of F2 27

Date: 2026-12-26. Status: accepted, reviewed. It extends [0152](0152-reference-data.md).

## Context

To test the engine and the data model, the team asked for an invented set to be loaded into each
type of source. That of ADR 0152 already brought almost everything, except several currencies, several time zones,
the Excel and JSON destinations, and the check that all sources answer the same.

## Decision

1. **New tables, without touching those there were.** `monedas`, `sucursales_exterior`, `tipos_cambio` and
   `pedidos_exterior`. The previous 24 tables come out byte for byte equal (there is a test against a
   saved manifest), so the parity of task 23 does not change.
2. **All invented.** The currency codes are of the X series, which belongs to no country. The
   time rules of each branch are written in the generator, like their names: the
   machine's zone database is not used.
3. **A single conversion rule**, written in `international-totals.ts` and repeated in SQL in
   `postgres.test.ts`: the last exchange rate with a date equal to or earlier than the local day, rounded to
   the decimals of the base.
4. **Answers checkable from any source.** `InternationalTally` recomputes the totals
   from the rows a source delivers, with memory that does not grow with the orders. Each connector
   that can be simulated has a test that compares them: Postgres, files (CSV and Excel) and API in
   the app; remote file (S3 and cloud folder) and online spreadsheet in their own package, which
   declares `@mixto/reference-data` as a development dependency (the app cannot import the
   test helpers of a connector without naming it).
5. **The manifest moves to version 2** and 1 is also read, with the new tables at zero. The
   configuration stays at 1.
6. **New destinations.** `xlsx` (one workbook per table, in chunks, with `fflate`, which was already in the
   repo) and `json` (one row per line, with the schema beside it in the shape of `bq load`).
7. **BigQuery is not simulated.** The community emulator crashes on the dry run the connector does before
   each query. Detail and table of all the sources in
   [test-data.md](../test-data.md).

## Assumptions, and what happens if they fail

- The S3, Drive and spreadsheet simulators reflect the public documentation. If the real service
  differs, the test passes and the connector may fail on use: the read fails, nothing
  is lost. It is closed with a test against each real service.
- The walk of the exchange rate can move far from the initial value in long histories. It only
  changes the figures: the announced total is computed with the rates that come out.

## Changes from the review

- The time zones, the currencies and the joins with branches and products were only guarded by the
  checksum, which is updated by hand with each change of the generator. Now there are tests that look at
  what the tables say of themselves: local day and time against the offset of the branch, currency,
  decimals, sign and price against the product, the total computed in SQL and the rows of the JSON.
- What each comparison shows: only Postgres computes the answers through a path of its own (SQL).
  CSV, Excel, API, S3, Drive and spreadsheet use the same calculation of the generator: they test that the data
  arrives whole through each connector, not that the calculation is right. None goes through the query
  engine or the shape one yet.
