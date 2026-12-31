# Run the tests of the app from its own folder

Date: 2026-12-30

**What happened.** The tests of `apps/web`, started from the root with `--root`, failed in the one that looks
for the folder of migrations. Time was spent looking for a mistake the change did not have.

**Cause.** That test finds the folder from where the command is started.

**Since then.** `cd apps/web` first, as `pnpm test` does. A failure in something the change does not touch is
run again on its own, from the right folder, before looking for its cause in the change.

**Guarded by.** Nothing yet: it is about how the command is started, and the CI always starts it well.
