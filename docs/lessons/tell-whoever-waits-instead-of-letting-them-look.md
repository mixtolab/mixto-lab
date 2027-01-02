# Tell whoever waits that it is their turn, instead of letting them look

Date: 2027-01-02

**What happened.** A page of nine charts took more than three seconds with nothing kept, and its source had worked for two.

**Cause.** A query that waits for its slot looked at the queue every 25 to 250 ms, and who released one told nobody. In a timeline of
every query, the slot stayed empty for up to 190 ms between one and the next. Each look also took the locks of the queue, so the ones who
waited slowed each other down.

**Since then.** Whoever releases a slot calls the next one (ADR 0480). Looking from time to time is only what is left for what another
instance does. A wait is looked for in a timeline of what runs, not in the time each query takes: there it does not show.

**Guarded by.** `apps/web/src/server/query-slots.test.ts`, "whoever releases a slot calls who it goes to".
