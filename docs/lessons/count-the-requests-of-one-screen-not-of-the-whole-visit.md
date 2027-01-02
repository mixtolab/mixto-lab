# Count the requests of one screen, not of the whole visit

Date: 2027-01-02

**What happened.** The walkthrough of variables on a phone failed once with the computer busy and passed six times in a row after: the
page seemed to ask for its data twice, the first time without its variable.

**Cause.** Whoever signs in lands on the home, which draws that same page small and asks for its data on its own (ADR 0383). The
walkthrough counted the requests of the whole visit. With a fast computer it left the home before that drawing asked, so the fault
depended on the load. Waiting five seconds on the home made it fail every time.

**Since then.** A walkthrough that counts requests says from which screen they come, and looks at that one only. One that passes when it is
repeated is not closed by repeating it: what makes it fail every time is looked for first.

**Guarded by.** `apps/web/e2e/visor-variables-ruta.ts`, which leaves out what is asked from another address.
