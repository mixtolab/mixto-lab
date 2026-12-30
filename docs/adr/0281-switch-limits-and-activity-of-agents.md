# 0281. The switch, the limits and the activity of agents

Phase and task: F2b · 12

Date: 28-Dec-2026. Status: proposed, not reviewed. Task 12 of F2b and another pending item. Touches sensitive paths
(`packages/db/src/schema.ts`, `server/agent-door/`, `server/auth/`) and adds migration 0050. What is
marked as a proposal was not asked for by the plan.

## Context

The agents' door (ADR 0262) lets into any workspace where someone creates a key, without an
administrator having turned it on, and the only thing it leaves of each call is two lines in the technical
log. ADR 0262 already said that task 12 brings the switch, off from the factory, before or together
with the key screen, and that `journal` and `limited` move to writing in a table.

## Decision

**1. The switch belongs to the workspace and is born off.** Table `agent_settings` (one row per workspace). Without
a row the door is off, so neither a new workspace nor one that already existed is left open without
an administrator (`agent.configure`) turning it on. Changing it leaves an audit row with before and
after (`agent_settings.changed`).

**2. It is looked at on each call, without keeping the answer.** The door reads it after the key (whoever does not
bring a valid one does not find out whether it is on) and `host.caller()` reads it again on each
call, so turning it off cuts the next one even if the agent is still connected and its key still valid.
A call that was already running when it was turned off finishes, but its reply is not delivered: before noting the end,
`runTool` asks the host (`ToolHost.holdReply`) and, if the switch is already off, the reply is
changed to `agents_off`. The note stays as **withheld** (`withheld`) with what was read (rows and datasets) and
the agent receives the reason, not an internal failure; if it was a write, it is told that the draft may have been
saved. It is not a failure to note: it is not logged as one.

**The attempts with the door off are counted.** Each one adds to `agent_call_limited` with the reason
`agents_off`, by authorization and minute (never one row per attempt), and is seen on the screen. That way whoever turns off
the door because of a problem sees whether the agent keeps insisting. A key that is not valid is not counted here: it follows its
usual path (ADR 0262).

**3. A cap of calls per authorization in 24 hours.** Table `agent_call_window`, one row per
authorization, with a fixed window that the first call opens. It is counted with a single statement
(`insert … on conflict do update … where calls < cap`) on that row: two calls at once do not go past
the cap and neither a lock nor a time window is needed. `auth_throttle` is not used because its cleanup deletes
windows of more than an hour. The cap of each workspace is stored in `agent_settings.calls_per_day`; empty
takes `AGENT_CALLS_PER_DAY_DEFAULT` (5000, **proposal**). The maximum that can be set is a million.
The per-minute cap of each tool stays where it was (ADR 0258).

**4. Each call is kept in `agent_call`.** `journal.start` writes the row before doing anything (if it
cannot, the call is not made) and `journal.finish` completes it: result, reason, duration, bytes,
rows, whether it was cut, whether it stayed uncertain and which datasets and pages the rows came out of. A row without
a result is a call that was cut. The row **never** carries the input or a value of the data:
only the keyed fingerprint (`ADR 0262`) and the identifiers. It carries no foreign key to the
authorization or to the person: the activity has to stay readable when they are deleted, and that is why the
name of the authorization is copied when writing the row. It does fall with the workspace.

**5. What is held back is counted, not written.** `journal.limited` adds to `agent_call_limited`, one row per
authorization, tool, reason (`per_minute` or `per_day`) and minute. An agent in a loop does not make
the table grow just when the limit holds it back (ADR 0258).

**6. The activity is seen in Settings → Agents** (`agent.configure`): the switch, the cap, what was held back
in the last 24 hours and the list of calls with a filter by authorization and result, paginated with
the same cursor as the audit (ADR 0077). A call without a result is seen as "Sin terminar".

**7. Retention, also per workspace.** `agent_settings.retention_days` (1 to 3650; empty means 90, **proposal**). The
hourly cleanup deletes the notes and what was held back that are older than the term of their workspace, and the 24-hour
windows that already closed. It is changed on the same screen as the cap; a term that is shortened deletes in the
next cleanup, and one that is lengthened does not bring back what was already deleted.

**8. The failures of the door before the protocol.** `handleAgentDoor` catches what is thrown by looking up
the key, looking at the switch or reading the body, notes it as `agent.door_failed` (with the
identifier of the request, which the route log already brings) and answers a 500 with the shape of
the other replies, without the error message.

## What is assumed

- **The daily cap is per authorization, not per person:** whoever has several keys has a quota for
  each one, the same as the per-minute limit (ADR 0262). A cap per person or per workspace is left for
  whoever asks for it; the switch already cuts everyone off.
- **Turning off does not interrupt the tool that is running**: it lets it finish within its deadline and withholds its
  reply. If the process goes down halfway, the note is left without a result.
- **The two starting values (5000 calls per day and 90 days) are proposals, and each workspace changes them.** If they fail, nothing is lost or
  corrupted: a low cap rejects calls with the waiting time, and a short retention deletes
  old activity (the audit of changes is not touched), never data.
- **Listing tools has no limit of its own** other than the daily cap, which counts it as one
  more call when it goes through `tools/call`; `tools/list` is only held back by the switch.

## On updating an installation that already exists

The door is left **off in every workspace**, also in those that already existed (without a row, off) and nobody is
told: the person sees it on entering Settings → Agents. Today it cuts nobody off, because no screen
creates keys yet. The key screen (task 13) has to say that the door is off when it
is; if not, someone creates their key and the agent does not get in without anyone explaining why.

## What was left out

- A cap of rows or bytes per day: the cap of calls and that of rows per call (ADR 0258) already
  bound what goes out; measuring it per day calls for a counter that can be tested and is left for when
  real use is measured (task 15).
- Exporting the activity and warnings when an authorization reaches its cap.
- Revoking from this screen: the key screen is task 13.

## The screen follows the app's frame (28-Dec-2026)

The team asked that everything visual follow the design system and be compared before building. The tab was compared
with its structure (activity page: header, filters in chips, rows with status) and with
ADR 0222, 0240, 0241 and 0243. The screen uses `FormPanel` for the switch and the limits, `Panel`
for the held-back calls and the activity, `StatusChip` for the state of the door and the result
of each call, and `ChoiceMenu` (two buttons with a menu, in the address) instead of two loose
selectors. Only the shape changes: the data, the permissions and the texts of the activity do not change.
