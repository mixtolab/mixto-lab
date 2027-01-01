# A time limit on a model's reply covers all of it, not only its start

Date: 2027-01-01

**What happened.** The analyst's request to a model had a limit of 60 seconds. Against a local server
that started the reply and then sent nothing more, all three providers were still waiting after 150
seconds.

**Cause.** The timeout handed to the providers' libraries stops counting when the reply starts to
arrive. What runs later had no limit unless the caller brought one, and the analyst brought none.

**Since then.** The model adapter puts its own deadline on the whole request, for the analyst and for
the builder's step.

**Guarded by.** `packages/agent/src/pi-step.test.ts`, that fails with the old mistake.
