# 0344. The chart library reads a year under 100 as written

Phase and task: Fix

Date: 2026-12-31. Status: accepted.

## What was happening

A time axis drew an instant of the years 0001 to 0099 in the years 1901 to 1999: `0050-01-01T00:00Z`
was drawn in 1950, with the labels of 1950. The library parses a text with `Date.UTC` (or `new
Date(year, …)` without a zone), and both read a year under 100 as one of the twentieth century. The
layer accepts those texts, and the marks of the axis (ADR 0169) already counted such years.

## Decision

`parseDate` (`lib/util/number.js`) goes corrected in the library patch of ADR 0218: with a year
under 100 the year is set again. Every place of the library that reads a date goes through it: series,
marks, the ends of an axis and the zoom.

Converting the texts to numbers in the layer was not chosen: each new place that takes a date would
have to remember it, and the library would keep reading them wrong.

## What is assumed, and what happens if it fails

That the files of `lib/` are the ones loaded, as ADR 0218 says. Another version of the library drops
the patch: `time-years.test.ts` goes red.
