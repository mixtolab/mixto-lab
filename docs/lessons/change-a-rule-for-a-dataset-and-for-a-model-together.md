# Change what is asked of a dataset and what is asked of a model together

Date: 2027-01-02

**What happened.** A widget of parts said how much its total had changed over a dataset, and over a model it said the total alone
when the measure was an average or a distinct count. It was found reading the code to draw the 100 % bars, and the same night
somebody else found it in the total of a table: it was corrected twice, in two branches, with two decisions.

**Cause.** Two changes were made at the same time. One began to ask the whole with its comparison, only for a dataset. The other one
taught a model to compare, copied what a dataset did until then, and left it written in a comment: «only the parts are
compared, as in a dataset». Each one was right about what it had in front.

**Since then.** The whole of a model is asked with the comparison of its parts, and one decision says it
([ADR 0463](../adr/0463-the-total-is-compared-like-its-rows.md)); the other one was taken out before it was published. What else a
model is asked apart from a dataset was looked at in `page-data.ts` and `wholes.ts`: the cap of rows and the names already say the
same. Whoever changes what a widget is given tries it with the two, with a figure that adds up and with one that does not. And what
is found outside of one's own work is told before it is corrected: it may already be in somebody's hands.

**Guarded by.** `apps/web/src/server/model-query.test.ts`.
