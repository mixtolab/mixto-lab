# Add what a type may declare also to what checks it, and try it with a type that declares it

Date: 2027-01-02

**What happened.** A widget could say that it looks before the period chosen (`before`, ADR 0457), and the
first one that did it was refused by the contract: it would not have been offered in any installation.

**Cause.** The key was added to the TypeScript type of what a widget declares and not to the schema that
checks it, which takes no key it does not know. Everything passed because no widget declared it yet.

**Since then.** The schema takes it, from one period up to as many as a page may ask for. The other keys of a
slot and of its data were compared with their schema, and none was missing.

**Guarded by.** `packages/widgets/src/suite.test.ts`, that checks a type that declares it.
