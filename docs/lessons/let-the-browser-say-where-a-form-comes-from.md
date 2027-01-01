# Let the browser say where a form comes from, on the screens with a token too

Date: 2027-01-01

**What happened.** Accepting an invitation with Google was rejected as a request from another site. With a
password it worked, and so did every other button of Google. It was seen by the first walk that did it the
way a person does; the tests of the route, which write their own headers, passed.

**Cause.** The screens whose address carries a token answered with `Referrer-Policy: no-referrer`, so that
the token does not leave in the `Referer`. With that policy the browser also sends `Origin: null` when a form
is submitted, and the guard of the routes, which compares the origin, takes it for another site. Server
actions did not show it: they are asked for from the page's code and carry the real origin.

**Since then.** Those screens say `strict-origin`: where the page is, and never its path, which is where the
token goes. It was looked for in the two of them, the invitation and the new password.

**Guarded by.** `apps/web/e2e/sign-in-with-google.spec.ts`, that accepts an invitation with Google in a real
browser, and `apps/web/src/server/security-headers.test.ts`.
