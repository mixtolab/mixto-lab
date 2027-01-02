# What was not counted is said, and what is missing is looked for table by table

Date: 2027-01-02

**What happened.** Nine tables were brought into a model and the map offered to join the brands, the classes and the hours
with each table of facts, but not the stores, which four of them have and where each code is once. Nothing on the screen
said that something was left without comparing.

**Cause.** Two at once. A reading that ran out of time was written in the log and treated as «these do not go together», also
when nobody had asked to wait. And once two tables of facts shared one list, the map took all of them as already joined: it
looked at whether there was any way between two tables, and two facts that share the brands have one, though neither of them
can be separated by the stores of the other.

**Since then.** A reading that did not finish leaves the answer as «some was not compared», which offers to count it, and what
is asked for has the time of any other query. For a table nobody looks up, what counts is whether it reaches each list, not
whether they are in the same group.

**Guarded by.** `apps/web/src/lib/model-map/counted.test.ts` and `apps/web/src/server/bring.test.ts`.
