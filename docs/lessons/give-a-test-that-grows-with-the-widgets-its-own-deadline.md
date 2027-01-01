# A test that goes through every widget type carries its own deadline

Date: 2027-01-01

**What happened.** #156 went red for one test out of 15,325: the one that puts every widget type of the gallery
on a single page, twice, ran out of its five seconds. That pull request does not touch it.

**Cause.** The test does more each time a widget type is added or learns something. In five runs of the CI it took
1.3, 1.7, 1.8, 4.1 and 5.4 seconds, depending on how loaded the machine was. The one of 4.1 is from another pull
request, so it was about to happen to any of them.

**Since then.** That test carries its own deadline, as [ADR 0042](../adr/0042-test-deadlines.md) says for the ones
that do need more time. The five seconds of the others stay: they warn when something hangs. A new test that goes
through every type is given its own from the start.

**Guarded by.** Nothing yet: no check says which tests are close to their deadline.
