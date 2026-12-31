# 0229. The format of numbers and dates is chosen, not assumed

Phase and task: The team, 26-Dec

Date: 2026-12-26. Status: in PR. Request of the team. Replaced in one part, the words of the dates of a
page, by [ADR 0372](0372-the-words-of-a-date-follow-the-screen.md).

## Context

The team asked that Mixto Lab not bring fixed what the values are: the engine interprets what it sees and whoever
uses the app decides how to show it ("I am in Chile, I want to see it in pesos"). Currency and time
zone already belonged to the workspace (ADR 0164). The country did not: numbers and dates were written with the
interface language, which is only `es` or `en`. With pesos one saw `1.234.568 CLP` and `26/12/26`, and in
Chile it is written `$1.234.568` and `26-12-26`.

## Decision

- The workspace adds `format_locale` (`es-CL`, `de-DE`, `en-IN`), apart from `locale`, which is still
  the interface language. Empty, it is written as in `locale`: nothing changes for a
  workspace that did not choose it. It was not kept in `locale` because language and country are chosen separately
  (interface in English and German format).
- The list of countries is not written in the code: it comes out of the `Intl` data
  (`formatLocales` in `@mixto/core`), with the most likely language of each country and those of the
  interface. Only a tag with data of its own goes in (`isFormatLocale`), because with another `Intl`
  would use a different format without warning.
- The browser proposes its country only if it declares it, and only on the first start. The currency is still
  always chosen.
- What nobody chose is not saved: in the settings the option is "Como el idioma del espacio", and
  saving something else on that screen leaves no format fixed.
- The data of pages and charts is written with the workspace format. The app screens
  use the screen language, with the workspace country when it is of that language, so that a
  sentence and its date do not come out in different languages.
- The order of texts still uses `locale`, the workspace language, also in tables: the
  environment of a widget carries it apart (`language`) from the format.
- `check:agnostic` fails if the product, outside the tests, writes a language with a country.

## What is assumed

The browser may bring less language data than the server. If it knows the language of the chosen
format but not that country, it writes with that of that language without a country. If it does not know the language (Chromium does not
bring Icelandic, Georgian or Maltese, among others, and the server does), building the formatter would fail and
take the screen with it: it writes as in the workspace language (`engineLocale`). In both cases
the separators change, never the figures. The list that is offered is the browser's, and what is saved
appears even if the browser does not have it.

## What is missing

A different currency or unit per column, and reading from a file dates and numbers written in other
ways. They go apart.
