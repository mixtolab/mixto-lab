# 0334. An expression takes time in proportion to its text

Phase and task: Maintenance

Date: 2026-12-30. Status: proposed, not reviewed. It follows ADR 0231.

## What was happening

CodeQL listed 37 alerts on `main` and nobody had read them one by one.

## What was decided

An alert about an expression is judged by what bounds the text before it reaches the expression,
measured at the public function in front of it, and not by the pattern alone. A length cap in a Zod
schema is not such a bound: Zod runs `regex` also when `max` has already failed.

Three expressions were corrected. Each has a test that fails with the previous one.

| Where                                                | What was wrong                                                                                                                     | Before                     | Now        |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------- |
| MongoDB connector, `digitsOf` (not in CodeQL's list) | The shape ADR 0231 corrected, and `0+$`                                                                                            | 25 s at 100,000 characters | 1 ms       |
| `connectors-installed.cjs`, the `"use client"` check | A comment could stretch past its closing mark: code between two comments passed as comment, and the time doubled with each comment | 120 s with 32 comments     | 5 ms       |
| `check-page-walks.mjs`                               | A backslash inside a class could be read two ways: the time doubled with them                                                      | 36 s with 40               | Under 1 ms |

The three read the same as before what is well written: every text of up to seven characters of its
alphabet for the number, and every source file of the packages for the directive. The walks differ
only on text that is not JavaScript.

## The alerts that are not a flaw

In the product and its scripts:

| Where                                    | Why                                                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `connectors/values.ts`                   | A fraction has at most 9 digits (`DATETIME_TEXT`, `TIME_TEXT`)                                                                    |
| `query/compare-times.ts`                 | It only reads rows that passed `isCommonValue`: at most 9 digits                                                                  |
| `core/data-access.ts`                    | 60 digits, checked before                                                                                                         |
| `query/parameters.ts`                    | 1,000 digits before it. The worst allowed request, 100 such numbers, took 150 ms                                                  |
| `reference-data/international-totals.ts` | Generator of test data, a development dependency                                                                                  |
| `platform/files/s3.ts`                   | It reads the answers of the installation's own storage                                                                            |
| `core/secrets.ts`                        | It reads the installation's own key                                                                                               |
| `core/formula/text.ts`                   | Sticky: a single start. 4 ms with 160,000 characters                                                                              |
| `server/auth/throttle.ts`                | It takes the digest of an email to name a counter, not of a password                                                              |
| `server/auth/password-words.ts`          | It looks a candidate password up in a list of common ones; nothing is stored. Passwords are kept with scrypt                      |
| `compuerta/git.mjs`                      | The names reach the shell as quoted positional parameters                                                                         |
| `compuerta/ejecutar.mjs`                 | It starts no shell; whoever asks for `sh -c` passes a fixed text, the package's own `test` script or a setting of whoever runs it |

The other 23 are in tests and test tools: patterns that are exponential on purpose, for the widget
contract to refuse (4); removing tags from a drawing the test has just made (6); replacing only the
first mark, or a value without backslashes (6); test servers that redirect or repeat an error on
purpose (4); expressions over the test's own text (2); a digest to compare with (1). None was changed.

They stay open on GitHub: dismissing them is a decision for whoever maintains the repository.

## The same shape elsewhere

Every expression written in the product code (616) and those built while its modules load were run
against long repeated texts, and the slow ones were read to find what bounds them. It is a search by
trial: it can miss one that needs a very particular text.

Two were left as they are. `widget-table/rows.ts` has the shape of ADR 0231, but only numeric columns
reach it, with at most 1,000 digits. The code-span expression of `check-guides.mjs` slows down with
thousands of backticks, and only the guides of the repository go through it.
