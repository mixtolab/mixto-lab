# Give each problem a tool reports its path

Date: 2026-12-30

**What happened.** An agent that sent a page with a field the app does not take was told `invalid_fields`
and not which one.

**Cause.** The page service reports `{ field, problem }`. A tool reply only carries problems that have a
`path` and a `reason`, and drops the rest without a word.

**Since then.** The tools turn the fields into paths. Looked at too: the dataset service has the same
shape and no agent tool writes datasets; parameter problems were already turned into paths.

**Guarded by.** `apps/web/src/server/agent-door/tool-messages.test.ts`, that fails with the old reply.
