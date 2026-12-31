# 0230. The product is called Mixto Lab

Phase and task: Publishing

Date: 2026-12-26. Status: accepted, not reviewed.

## Context

The brand had been closed with the company Mixto Lab and the product Mixto. On 26-Dec-2026 the team decided
that the project, the page and everything is called Mixto Lab.

## Decision

- All text that is read says "Mixto Lab": the app in both languages, the emails, the documents, the
  comments and `NOTICE`.
- The internal names do not change (proposal, unconfirmed): packages `@mixto/*`, variables
  `MIXTO_*`, cookies, database and tables. Changing them would break installations and they are not seen.
- `pnpm check:agnostic` fails if a file writes "Mixto" without "Lab" (`productName` in
  `scripts/agnostic.config.json`). It looks at every text file and not only what is visible: separating which
  text is shown is fragile. Left out are the logo files, the two of the brand analysis,
  this record and the test of the rule.
- The full logo of the app moves to the variant that was already in the brand and is used by the site,
  `docs/brand/logo/svg/mixtolab-logo-*.svg`, without redrawing anything; the symbol and the icons do not change.
  A test compares the strokes of the app with that file. The files of `docs/brand/logo` that
  write "mixto" stay as they are.

## What is assumed

That "Mixto" with a capital is always the name. If some text starts a sentence with the common
word, the check fails and the sentence is rewritten: no data is lost.
