# Measure a drawing on a computer without a graphics card

Date: 2026-12-31

**What happened.** With the moving light of the public screens, three walks of signing in and recovering
the password went over their minute on GitHub. The others passed, but signing in took 26 seconds instead
of 3.5.

**Cause.** Those machines have no graphics card and Chrome imitates it with the processor. The code asked
for the light not to be drawn there, with `failIfMajorPerformanceCaveat`, and Chrome lets its own
imitation through. The decision said that the card stayed in that case and nobody had tried it: the test
took the drawing away altogether, which is another case. Besides, the rule for slow computers did not
count the frames of more than half a second, the slowest of all.

**Since then.** The imitation is known by its name, and a computer that cannot keep up is left with the
light still. What a decision says of a kind of computer is tried with that kind of computer: Playwright's
browser, which has no graphics card, is one.

**Guarded by.** `apps/web/src/components/arch-light/pace.test.ts` and, in
`apps/web/e2e/public-backdrop.spec.ts`, the walks with an imitated card and with a computer that cannot
keep up.
