# Decide who sees something by what it names, not by what is left once it is expanded

Date: 2027-01-02

**What happened.** While calculated columns were being built, one made from another calculated column showed the values of a
protected one. It was found before it was published, on looking at why taking a column out did not warn that another one used it.

**Cause.** Both questions, who is affected and who may see it, were answered over formulas with the others already written
inside them. A calculated column that had been marked as protected itself is no longer in there: only the columns of the query are. So what
came out of it was taken for open.

**Since then.** `withCalculatedFrom` goes by the names each formula says, one link after another until nothing else is added, and access, the panel
that closes columns and the warning before taking one out all ask it. Expanding is only for calculating.

**Guarded by.** `packages/core/src/formula/columns.test.ts`, that fails with the old way.
