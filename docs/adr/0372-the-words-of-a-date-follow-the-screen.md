# 0372. The words of a date follow the screen, its figures the format

Date: 2026-12-31. Status: in PR. Request of the team. Replaces one part of
[ADR 0229](0229-the-format-is-chosen-not-assumed.md): with what the dates of a page are written.

## Context

ADR 0229 told the language of the screen apart from the format of the workspace, and decided that the
data of a page is written with the format. One tag wrote both the figures and the names of the months.
Whoever reads the app in English with the format of Chile saw, on the same page, «Goals this quarter»,
«5 de oct al 27 de dic» and «updated today at 3:57 p. m.»: the sentences in one language and the dates
inside them in another. For the screens of the app that same decision already kept a sentence and its
date together; the pages were left out.

## Decision

- **What has a word goes in the language of the screen; what is only figures, in the format.** A
  month, a day of the week, a.m. and p.m., what joins two dates, a list («a, b and c»), how long ago,
  and the unit of a length of time (`1.234 days`) are words. Amounts, separators, currency, digits and
  a date in figures (`26-12-26`, `26.12.2026`) belong to the format.
- A date with a word is written **whole** in the language of the screen, also its order: «Dec 26», not
  «26 Dec». A date in figures is never turned around: with the format of Chile, the 5th of December is
  `05-12-26` also in English.
- The clock is the format's: an English screen with the format of Germany says `15:57`; with that of
  Chile, `3:57 PM`.
- The environment of the format function carries it apart: `words`, beside `locale`. Without it,
  everything is written with `locale`, as before. The format function looks at what each shape writes
  to know whether it has a word: no list of countries is kept, and a widget decides nothing.
- `words` is what `screenLocale` gives, the rule the screens already had: the language of the screen,
  with the region of the format when it is of that language. With the screen and the format in one
  language nothing changes.
- The analyst reads the page with the same words, because it answers in the language of the screen and
  copies the dates it reads.

It was tried before, and left, to create the sample in the language of the format (ADR 0370): the
sentences of the widgets follow the screen, so the mix grew.

## What stays as it was

- A page is still seen with the format of the workspace: two people with different screen languages
  read the same figures, and now each one their dates.
- The order of texts still goes with the language of the workspace (`language`).
- What people wrote (titles, names of columns) is not translated.

## What is missing

The short form of a large figure keeps the abbreviation of the format: with the format of Chile, an
English page says «$25,8 M» and «$12 mil». Changing only the word would change the figure, because each
language cuts at other thousands (`1200 M` in Spanish is `1.2B` in English).
