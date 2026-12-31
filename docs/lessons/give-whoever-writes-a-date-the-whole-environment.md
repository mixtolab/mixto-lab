# Give whoever writes a date the whole environment, not only its `locale`

Date: 2026-12-31

**What happened.** With the screen in English and the format of Chile, a page said «Goals this
quarter» and, under it, «5 de oct al 27 de dic · updated today at 3:57 p. m.».

**Cause.** One tag, `locale`, decided both how figures are written and the language of the months. The
rule that a sentence and its date go in one language existed, but only for the screens of the app
(`screenLocale`): the pages took the format alone. The case had been written down in ADR 0229 as an
example of what could be chosen, and no test looked at a page with the two different.

**Since then.** The environment carries `words` beside `locale` (ADR 0372). `calendarWriter`,
`rangeWriter` and `periodWriter` take the environment: passing them `environment.locale` writes the
months in the language of the format. Looked for in the charts, the tables, the period control, the
comparisons, the home, the editor and the analyst. Whatever has two settings that can differ is tested
with them different.

**Guarded by.** `packages/core/src/format-words.test.ts`, `apps/web/src/lib/use-widget-format.test.tsx`,
`packages/widgets-kit/src/named-columns-words.test.ts`,
`packages/widget-control-date-range/src/words.test.tsx` and `apps/web/e2e/one-language.spec.ts`, that fail with the old mistake.

**It happened again** the same day, in a widget that was being built on another branch and passed only the
`locale` to what names its dates. It compiled, because a text was taken too. What names the columns of a
chart no longer takes one (`packages/widgets-kit/src/named-columns.ts`), and
`packages/widget-goal-gauge/src/goal.test.tsx` draws a goal with the two different.
