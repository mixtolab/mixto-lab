# Say in the privacy policy what each table keeps of a person

Date: 2027-01-01

**What happened.** The privacy policy of mixtolab.com was published with the accounts, the sessions and the
changes, and without the rest of what an installation notes of each person: the queries they ran, how their
agents and the analyst were used, and, since that same day, which pages they open and when they last came in.

**Cause.** What the product sends out was compared with the code, with its tests. What stays in the
installation was written from memory. The rule to correct the policy along with the product was in the
README of the site, and nothing asked for it.

**Since then.** The policy has a section for what is noted of its use: what, for how long and who sees it. It was
written by going through every table of `packages/db/src/schema.ts` that names the person it is about, and that list
is now a test. The names of who created or changed something are in the policy as the record of changes, and the test does
not go through them.

**Guarded by.** `apps/site/test/policy.test.ts`: it ties each of those tables to the words of the policy that name it, in
both languages. It fails if a table starts to keep something of a person and is not there, if the words are gone, and if the
days it is kept are no longer the ones the policy says. It cannot read whether the words are right: that is for whoever
reviews. Its first version compared the tables with a list and not with the policy, so it passed with the old text. Tying each
one to its words showed what was still missing: the drafts, the favorites and what each person last chose in a page.
