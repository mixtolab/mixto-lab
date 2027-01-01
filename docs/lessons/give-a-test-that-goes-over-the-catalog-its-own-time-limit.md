# Give a test that goes over the whole catalog its own time limit

Date: 2026-12-31

**What happened.** The test gate went red on a pull request that does not touch the gallery: «todos juntos en
una página no se pisan ni repiten nombres» did not end within 5 seconds.

**Cause.** The test adds every installed widget type twice, 54 pieces today, so it takes longer with each type
that is added. On a developer's machine it takes 1 to 3 s, most of it adding the pieces; under the load of the
gate the default limit of 5 s is not enough. Its neighbor, that goes over every control of three widgets, took
almost 4 s there.

**Since then.** Both have a limit of their own. A test whose work grows with what is installed is given one when
it is written. Only the tests of that file were measured.

**Guarded by.** `apps/web/src/server/page-editor.test.ts`, where the limit is. Nothing yet finds another test
that goes over the catalog with the default limit.
