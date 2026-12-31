# Run the walks that look at a screen in both languages when what it says changes

Date: 2026-12-31

**What happened.** The words of a date went to the language of the screen, and two walks of the indicators
went red in the CI: with the screen in English they still asked for «1 mar 2026». The change had been
handed over with its own walk passing and these two never run.

**Cause.** The old texts were looked for in the code and in the unit tests, not in `apps/web/e2e`. The
text was in a file that the walks share and that receives the language, so no walk names it.

**Since then.** When what a screen says changes, its old text is looked for in `apps/web/e2e` too, the
shared files included, and the walks that use them are run before opening. The other two places with that
date only look in Spanish, and stay the same.

**Guarded by.** `apps/web/e2e/indicadores-comun.ts`, that asks for the date in each language.
