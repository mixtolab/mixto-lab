# A request that carries a key follows no redirect

Date: 2027-01-01

**What happened.** The last check before calling a model looks at the address the request goes to,
and the request still followed a redirect. In a test with a local server, two of the three providers'
key headers reached a second origin.

**Cause.** `fetch` follows redirects unless told otherwise, and on another origin it drops
`authorization` only. The check ran once, on the first address.

**Since then.** The model's request is sent with `redirect: "error"`. The app's other server
requests that carry a credential were searched: connectors, source reads, file storage and images
already say what to do with a redirect. The sign-in with an identity provider passes on what its
library asks for and was not examined.

**Guarded by.** `packages/agent/src/pi-step.test.ts`, that fails with the old mistake.
