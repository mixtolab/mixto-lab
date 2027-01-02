# Open what was published as a browser does, and look at what it asks for

Date: 2027-01-01

**What happened.** The website was published with a policy that says it has no analytics. Each page was
asked for with `curl`, was right, and carried nothing of anyone else. In a browser, the same pages asked
for a visit counter of the host.

**Cause.** The host adds its counter to the pages of a domain on its own, and only when whoever asks says
it is a browser. The answer to `curl` was another one. The security policy of the site blocked the
counter, so it never ran.

**Since then.** The pages are served with `no-transform`, which the host respects, and what was published
is compared with what the code writes, asking as a browser does. That comparison found it again in the
page for an address that does not exist, whose headers the host writes: there the security policy still
blocks it.

**Guarded by.** `apps/site/test/site.test.ts`, that fails without `no-transform` or with a looser security
policy. What is being served is looked at by `pnpm --filter @mixto/site check:published`, by hand after
publishing.
