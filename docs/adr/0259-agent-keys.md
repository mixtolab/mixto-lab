# 0259. The agents' keys: create, expire and revoke

Phase and task: F2b · 2

Date: 27-Dec-2026. Status: in force. Task 2 of F2b. Touches the sensitive path
`apps/web/src/server/auth/` (`agent-grants.ts`, new) and adds migration 0046. What is marked as a
proposal was not asked for by the plan.

## Context

An outside agent acts for a person, in a workspace. The plan asks that that authorization inherit
the person's permissions without widening them, that it have a scope and an expiry, that the key be shown
only once and that a revoked or expired key be rejected on the next call. Without a grace
period: the next one.

## Decision

**1. One table, `agent_grant`.** One row is one authorization: person, workspace, name, scope,
key fingerprint, expiry, last use and revocation. The plan named `access_token` for the
keys and `oauth_grant` for the approvals of task 4. Only one goes: revoking everything, reading who
calls and noting a call have to hold for both, and with two tables each of those things
would have to be remembered twice.

**2. It is read again on each call.** `readAgentCaller` looks up the fingerprint, the member and the workspace
in a single statement and keeps nothing for the next one. It is the `caller()` of `runTool` (ADR 0258).
Everything that cuts off comes out of there:

| What happened                                 | The next call     |
| --------------------------------------------- | ----------------- |
| The key was revoked or expired                | `unauthenticated` |
| The person was removed from the workspace     | `unauthenticated` |
| The workspace was deleted                     | `unauthenticated` |
| The person lost the permission that is needed | `forbidden`       |
| The tool asks for more than the scope         | `forbidden`       |

The permissions are not copied into the key: they are those the person has at that moment. If they are
widened, the key inherits them, up to where its scope reaches.

**3. The row hangs from the member one.** Removing someone from the workspace deletes their keys, and if they come back
in they do not revive. The database does it, so it holds for any path that removes a member.

**4. The key** is `mixto_key_` plus 32 random bytes. The fixed start lets a secret finder
recognize it if someone pushes it to a repository, and lets the app log cover it by its shape
in any text or field (`scrub`). In the database its SHA-256 and its last four
letters are left, to recognize it in the list. It does not carry scrypt like a password: with 256 random bits there is
nothing to guess, and it is computed on each call. Everything that is not valid receives the same error: whoever
tries keys does not find out which one existed.

**5. It always expires.** 90 days if not said (the plan's value) and one year at most. The database sets the time and
compares it.

**6. Creating asks to have identified oneself recently** (ADR 0117), with the same gate as seeing the
sessions. A key lives longer than the session: without this, a copied cookie turns into months of
access. It also asks for `agent.use`. Nobody creates a key for another person.

**7. Revoking does not ask for it.** Cutting off access has to be quick, and what was cut is created again.
The owner revokes, even if they can no longer use the agent, and whoever has `agent.configure`, who can also
revoke all those of the workspace at once. They can also revoke those of an owner, even though ADR
0006 does not let one act on whoever has more permissions: revoking only removes access, and the owner creates another.
The others are answered that the key does not exist.

**8. Two things at once.** Creating takes that person's member row, and revoking all takes those of the
workspace. A half-created key is written before, and is revoked with the rest, or waits and is born
afterwards. By the same lock, several creations at once do not go past the cap. Revoking
all takes them in the order of their identifier: two at once queue up and do not get stuck.

**9. The last use** is noted at most once per minute. Without that, each call would write. If on
noting it the key is no longer valid, because it was being revoked at that moment, the call is rejected.

**10. Audit:** `agent_grant.created`, `agent_grant.revoked` and `agent_grant.all_revoked`, in the
same transaction as the change. They carry name, scope and expiry; never the key, its fingerprint or
its last letters. The one for revoking all says which they were and whose, because the rows are deleted after
30 days.

**11. The keys stay alive when the person changes or recovers their password** (the team, 27-Dec-2026).
Changing it closes the sessions, but does not cut off the agents. If someone knew the password, they could create
a key that lasts up to a year: the list has to be checked and those not recognized revoked. The person or whoever has
`agent.configure` does it, and the screen for doing it arrives with task 13. An
administrator closing someone's sessions does not revoke their keys either.

## Proposals

- The cap of one year and that of 20 valid keys per person and workspace.
- Asking for recent identification to create.
- The hourly cleanup deletes a key 30 days after it expired or was revoked
  (`RETENTION.endedAgentGrantsMs`), the same as an invitation. What happened with it stays in the
  audit.

## What is assumed

- A call that already went through `readAgentCaller` when it is revoked finishes: the cut is on the
  next one. Its deadline is that of the tool.
- **The key lives longer than a session.** `SESSION_MAX_AGE_HOURS` (720 hours if not said) forces
  signing in again; a key lasts 90 days and up to a year. With an identity provider, whoever has their
  access removed there stops getting in when their session expires, but their keys continue as long as they are
  a member of the workspace. What cuts them off is removing them from the workspace.
- The cleanup counts the 30 days with the app's time, as with everything else it deletes. If that clock
  ran far ahead, it would delete valid keys: it removes access, it never gives it.
- The database is a single one. If one day it is read from a replica, this read always goes to the primary: with
  a lagging replica, a revoked key would keep being valid for a while.

## For the tasks that follow

- **Task 3:**
  - `caller` is `() => readAgentCaller(db, llave)`, without memory between calls. Listing the
    tools also reads who calls.
  - The key already says the workspace and the person (`actor.workspaceId`, `actor.userId`). If the address of
    the door names a workspace, it is compared with that one and is not used to choose another.
  - The key travels only in `Authorization: Bearer`, never in the address or in a cookie, and the
    browser session is of no use to get in through the door. It is not written in any log.
  - `readAgentCaller` accepts any text or nothing, and always answers the same
    `unauthenticated`: the door answers 401 the same in all cases. Before looking it up it limits
    the attempts with keys that are not valid, and notes them without the key.
  - It does not look at permissions. `runTool` asks for `agent.use` on each call; whatever the door answers without going
    through `runTool`, like the list, it has to ask for itself.
  - There is no screen to create a key yet. The tests create it with `createAgentKey` and a
    session with `identified_at` set, like `sessionOf` in `agent-grants.test.ts`.
- **Task 4:** the approval is a row of this table, with whatever has to be added to it. The codes and
  tokens that are renewed go in their own, hanging from this one: that way revoking cuts off both ways. It has to
  release `secret_hash` and `secret_ending`, which today are mandatory and an approval does not have; add a
  second way of reading who calls, by the approval token; and decide whether approvals
  count in the cap of 20.
- **Task 12:** the note of a call points to the authorization with `on delete set null`, and keeps
  person, workspace and name apart: the cleanup deletes the row after 30 days. The default expiry
  and the maximum become workspace settings.
- **Task 13:** the screens use `listOwnAgentGrants` and `listWorkspaceAgentGrants`.
  `createAgentKey` fails with the reason `identifyFirst` or `tooManyKeys`. The name may carry invisible
  letters or ones that change the text direction, the same as that of a connection: the list isolates it
  on showing it. On changing or recovering the password it is advisable to warn that the keys stay alive and
  take the person to the list (decision 11).

## Ruled out

- **Keeping in memory who each key is.** It saves one read per call and breaks the condition: in
  another instance, a revoked key would keep being valid.
- **A signed key with the data inside.** It cannot be revoked without asking the database, and if one
  asks, the signature is superfluous.
