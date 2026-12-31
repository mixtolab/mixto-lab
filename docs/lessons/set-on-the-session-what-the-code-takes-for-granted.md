# Set on the session what the code takes for granted of the database

Date: 2026-12-31

**What happened.** On a database that is `serializable` or `repeatable read` by default, writes that
cross failed with an error the app does not handle.

**Cause.** The code was written for `read committed` and never asked for it: the tests run against a
database that has it by default.

**Since then.** The pool sets it on each connection. The migrations already named theirs.

**Guarded by.** `packages/db/src/pool-isolation.test.ts`, that fails without the setting.
