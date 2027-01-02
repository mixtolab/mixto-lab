# Give a test that goes over the whole catalog its own time limit

Date: 2026-12-31

**What happened.** The test gate went red on a pull request that does not touch the gallery: «todos juntos en
una página no se pisan ni repiten nombres» did not end within 5 seconds.

**Cause.** The test adds every installed widget type twice, 54 pieces today, so it does more with each type that
is added, and how long it takes depends on how loaded the machine is: in five runs of the CI, 1.3, 1.7, 1.8,
4.1 and 5.4 seconds, against a limit of 5. Its neighbor, that goes over every control of three widgets, took
almost 4 s on a busy developer's machine.

**Since then.** Both carry their own deadline, as [ADR 0042](../adr/0042-test-deadlines.md) says for the tests
that do need more time. The five seconds of the others stay: they warn when something hangs. A test whose work
grows with what is installed is given one when it is written. Only the tests of that file were measured.

On 2027-01-02 it happened again with the panel of the bridge: one test drew it some 700 times, once for
each control, data and size, and took 5.6 seconds on a busy machine. What can be told apart is not given
more time: it is now one test for each control, which also says which one fails. The time limit is for what
has to be seen all together.

**Guarded by.** `apps/web/src/server/page-editor.test.ts`, where the limit is. Nothing yet finds another test
that goes over the catalog with the default limit.
