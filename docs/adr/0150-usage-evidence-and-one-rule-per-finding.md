# 0150. Evidence of use in the PR and one automatic rule per finding

Date: 2026-11-25. Status: accepted. Step 2 of the verification track (follows ADR 0148). It only changes
templates.

## Context

With ADR 0148 there is a way to use the app as a person and leave evidence. But nothing asks to use it, and the
builders keep closing a visible change with tests and walks. Those tests only say that what someone foresaw
happens.

The reviews, for their part, find failures that come back: the same class shows up in another task because
nothing stops it by itself. The pass from F1 to F2 gathered those classes (K1 to K15) and automated them one by
one, but each new review still hands in its findings without saying how to stop them next time.

## What was decided

1. **Evidence of use.** If the change is seen or used in the app (a screen, a form, a flow, a message), the
   builder verifies it with `verify-mixto` and pastes in the PR an «Evidencia» section. It says what they did as
   a person, which entries of the feature they tried and which they did not, and what the skill leaves. If the
   change is not seen in the app, they say so in one line. A green walk does not replace it.
2. **One rule per finding.** Each serious and each minor one of a review, of its own or a boundary one, says
   which automatic rule would have stopped it: a test, a check in `scripts/`, a lint rule or one of the gate.
   It also says the file where it would live. If the rule already existed and did not stop it, it says why.
   - **In a review of its own:** for a serious one, the rule goes in the fix PR when it belongs to the task's
     files. If it belongs to another tool, it goes to the list of minor ones with its class.
   - **In a boundary review:** the rule goes written in the report and whoever fixes adds it.
3. **The reviews look at the evidence.** If the PR claims a use that does not reproduce, it is serious, because
   it claims a run that does not reproduce. If the evidence is missing in a visible change, it is minor.

## What was not decided

- No automatic check demands the evidence yet. Deciding from the diff alone whether a change "is seen in the
  app" is fragile. For now the orchestrator and the reviews look at it. If in practice it is skipped, it is
  automated with what the real cases say.
- Steps 3 and 4 of the track are left for later:
  - step 3 tests blind that the templates are followed;
  - step 4 is a nightly pass and merging without the orchestrator.

## If it fails

If the skill cannot start the app (Docker memory, the turn), the builder says so in the PR and does not invent
evidence. That way time is lost, not data.
