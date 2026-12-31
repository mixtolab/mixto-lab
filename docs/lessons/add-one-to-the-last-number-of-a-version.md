# Add one to the last number of a version, whatever it brings

Date: 2026-12-31

**What happened.** The desktop app went from 0.2.0 to 0.4.1 in two days, and the next one was going out as
0.5.0. Whoever uses it saw numbers skipped and did not know what they had missed.

**Cause.** The number in the middle went up each time there was something new, and nothing said how a version is
numbered.

**Since then.** Each version adds one to the last number of the one before. The number in the middle only goes
up when the version makes whoever has the app do something, and the first one when it stops being a preview:
both are written down with their reason. The guide of the desktop app says so.

**Guarded by.** `apps/desktop/scripts/news.test.mjs`, that goes red with 0.5.0 after 0.4.1.
