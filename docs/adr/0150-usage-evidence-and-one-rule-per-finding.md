# 0150. Evidence of use in the PR and one automatic rule per finding

Phase and task: Verification

Date: 2026-11-25. Status: accepted. Step 2 of the verification track (follows ADR 0148). Templates only.

## Context

ADR 0148 provides a way to use the app as a person and leave evidence. But nothing asks for it, and
builders keep closing visible changes with tests and walkthroughs. Those only show that what someone
foresaw happens.

Reviews, meanwhile, keep finding recurring failures: the same class reappears in another task because
nothing stops it automatically. The F1-to-F2 pass collected those classes (K1 to K15) and automated them
one by one, but each new review still delivers findings without saying how to prevent them.

## What was decided

1. **Evidence of use.** If the change is visible or used in the app (a screen, form, flow, message), the
   builder verifies it with `verify-mixto` and pastes an «Evidencia» section into the PR: what they did
   as a user, which feature entries they tried and which not, and what the skill leaves. If not visible
   in the app, they say so in one line. A green walkthrough does not replace it.
2. **One rule per finding.** Each serious and minor finding of a review, separate or boundary, states
   which automatic rule would have stopped it: a test, a `scripts/` check, a lint rule or a gate rule.
   It also names the file where it would live. If the rule existed and missed it, why.
   - **In a review of its own:** for a serious finding, the rule goes in the fix PR if within the task's
     files. If it belongs to another tool, it goes to the minor-findings list with its class.
   - **In a boundary review:** the rule is written in the report and the fixer adds it.
3. **The reviews look at the evidence.** A claimed use that does not reproduce is serious: it claims a
   run that does not reproduce. Missing evidence on a visible change is minor.

## What was not decided

- No automatic check requires the evidence yet. Deciding from the diff alone whether a change "is seen
  in the app" is fragile. For now the orchestrator and reviews check. If skipped in practice, it gets
  automated based on real cases.
- Steps 3 and 4 of the track are left for later:
  - step 3 blind-tests that templates are followed;
  - step 4 is a nightly pass and merging without the orchestrator.

## If it fails

If the skill cannot start the app (Docker memory, the turn), the builder says so in the PR without
inventing evidence. Time is lost, not data.
