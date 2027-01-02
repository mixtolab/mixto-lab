# Tell what was chosen from what came before by both its ends

Date: 2027-01-02

**What happened.** With a month chosen above, «What happened» told another one. If nothing had come of that
month, it told the one before. If the month was not whole, it left it out and also told the one before. And its
sentence about the goal added up the twelve months it looked at: «742 short» when it was 10.

**Cause.** A piece that looks before the period chosen (ADR 0457) gets all the rows together, with the first and
the last day that were chosen. The piece only used the last one. Its tests and its walk in the app chose a whole
month with data, where the last day is enough.

**Since then.** The reading of the dates says what came of the days chosen: all of it, only one that is not whole,
or nothing. With nothing, the piece says so. What is not whole is shown with its figure and compared with nothing.
What says nothing of how it went, like the goal, only gets the rows of the days chosen. It is the only piece that
looks before; one that starts to is tried with a period that has data, one that has none and half of one.

**Guarded by.** `packages/widget-findings/src/component.test.tsx` and `packages/widget-findings/src/steps.test.ts`,
that fail with the old reading.
