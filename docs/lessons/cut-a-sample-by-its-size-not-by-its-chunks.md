# Cut a sample by its size, not by the chunks it arrived in

Date: 2026-12-31

**What happened.** The separator of an uploaded file depended on how the file was split, and a large
chunk was read four times before the first row.

**Cause.** The sample was "chunks until at least 64 KB": the last one entered whole, whatever its
size.

**Since then.** The text is cut to the size of the sample before it is looked at (ADR 0345).

**Guarded by.** `packages/source-kit/src/delimiter-split.test.ts`.
