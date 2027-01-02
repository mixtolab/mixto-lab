# A choice of the screen holds for everything it names

Date: 2027-01-02

**What happened.** The connection of a page with nine tables was set to be read once a day. Opening the page a second and a
third time took the same: 138 readings of the source and 6 that were kept.

**Cause.** The engine only kept the rows of a dataset. What a model asks went by another way, which had been left «without
cache» in its decision record, and the screen offered the choice without saying that it did not reach it. Nobody had opened the
same page twice and counted what it read.

**Since then.** The statements of a model are kept under the same choice. When a part of the engine is left out of a
setting, the screen says it or the setting waits. The speed of a page is measured on its second opening too, by how many of
its readings reach the source.

**Guarded by.** `apps/web/src/server/model-query.test.ts` and `apps/web/src/server/query-cache.test.ts`.
