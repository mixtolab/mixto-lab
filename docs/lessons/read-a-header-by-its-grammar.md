# Read a header by its grammar, not with a lenient parser

Date: 2026-12-31

**What happened.** A source that answered `Retry-After: -1` or `1.5` was asked again at once, up to
three times, and a 503 with an empty or unreadable header was told as a limit and not as an outage.

**Cause.** What was not whole seconds went to `Date.parse`, which reads `-1` and `1.5` as dates long
gone. And the mere presence of the header counted as a request to wait. The same code was in three
places.

**Since then.** One function, in `@mixto/source-kit/http`, reads only what HTTP allows: whole seconds
or one of its three dates. The connectors use it, and a header it cannot read is as if there were none.

**Guarded by.** `packages/source-kit/src/http.test.ts`, «los estados de error».
