# 0171. Pull request trains in the local control and frozen maintenance

Phase and task: Method

Date: 2026-11-26.

Status: accepted (the team, 26-Nov-2026).

## Context

On 26-Nov-2026 the team asked to rethink the step by step: F2 was at 10 tasks of 35 after a week. It was measured, that day:

- **A single heavy run at a time.** There were 19 local controls, of 17 to 23 minutes each (some 6.5 hours of turn). The threads waited for the same turn: some 245 "still waiting" notices reached the orchestrator.
- **Reds foreign to the PR.** Of the 19 controls, 6 gave red and 5 of them not because of the PR. They were old tests that depend on the clock and processes terminated by a signal without an owner. Another change spent four controls without getting in.
- **More issues than closings.** Each day 23 to 55 issues were opened and 10 to 26 closed; there were 160 open, 108 of maintenance. Of what entered main, 2 to 6 PRs per day were tasks of the plan.
- **The written method was not followed.** The orchestrator answered each waiting notice and told the team about each one. It opened a review of its own for fixes that touch no sensitive path, and an issue of minor items per PR instead of one per boundary.

## Decision

The team approved these changes. GitHub Actions does not come back (the team, 26-Nov-2026): the control stays on the laptop, one at a time, and that is why what is gained has to come from running fewer controls and from their giving fewer foreign reds.

1. **The turn by order of arrival.** Today the `lockf` turn does not respect arrival: a control that releases the turn can take it again before one that was waiting (another change waited some 2 hours). Since 26-Nov-2026 the controls and the walks of the threads take the turn with `~/.mixto/turno.sh`. Each one draws a number and waits until nobody alive has a lower one. Then it takes the usual `lockf`, which is still what ensures that only one runs: if the line failed, the order would change, two would never run at once. A number whose owner died deletes itself, because it keeps the pid and the time the process started. If the turn is cut, everything the command started is cut: `lockf` alone does not forward the signal and left the command orphaned with its ports. It was tested with five in line (one killed with `kill -9` while waiting), with a cut to the owner and with the exit code of the command.
2. **The control runs outside the orchestrator's session.** On 26-Nov-2026 Orca restarted and cut halfway the first train, which was running as a Claude Code background task: it is the proven cause of at least one of the cuts of another change. Since then the orchestrator launches each control with `~/.mixto/aparte.sh <nombre> ~/.mixto/ci-local.sh <PR...>`. With a double fork and a new session, the control hangs from `launchd`: it is not a child of, or in the group of, or in the terminal of whoever launched it. The output is left in `~/.mixto/aparte/<nombre>.log` with the line `salida <código> <hora>`, and `kill -TERM -- -<grupo>` cuts it whole. It was tested that it survives the death of whoever launched it, that a cut leaves no orphans and that the exit code arrives as is.
3. **Trains.** `~/.mixto/ci-local.sh <PR1> <PR2> ...` puts together 2 to 4 PRs on main, one after another and in the given order, each one with its merge commit. It tests the result only once, with the declarations of all. `~/.mixto/fusionar.sh` with the same numbers pushes the last commit, which brings all of them. Before that it checks the chain: each merge has as first parent the previous one (the first, the current main) and as second the current tip of its PR. If the train gives red, it is split and each PR goes back to its control. A train does not change what is tested: each PR enters tested on the main it enters with.
4. **What only grows merges by itself.** The log, the ADR index and the notes at the end of an ADR merge by themselves, in the control and in `al-dia.sh`, with the rule of `juntar-agregados.py`: what is in main and what came before first, and only if nobody changed or deleted a line that was already there. Any other conflict stops the control.
5. **Review according to risk, as "Who reviews and when" already said.** Own review only for what is N4, the contracts and the sensitive paths. The minor items of each review go to a single issue per boundary (that of F2-3 is another change), not one per PR.
6. **Frozen maintenance.** A maintenance issue that is not a serious one of the phase waits for the boundary or for the maintenance pass. The threads that free up go to tasks of the plan, and to the serious ones of the phase that block them.

## What happens if it fails

- **A red train** costs the same as a red control, and afterwards it has to be split. With the foreign reds still alive, a train is more likely to give red than a PR alone. That is why trains start when other changes enter.
- **Merging by itself** never loses a line: if someone changed or deleted a line that was already there, it stops and says so.
- **Freezing maintenance** leaves minor defects alive for longer. None loses data or opens an access: those are serious and are not frozen.
