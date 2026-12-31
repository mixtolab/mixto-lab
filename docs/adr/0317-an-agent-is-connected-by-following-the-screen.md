# 0317. An agent is connected by following the screen

Phase and task: The team, 30-Dec

Date: 30-Dec-2026. Status: proposed, not reviewed. Issue
[#29](https://github.com/mixtolab/mixto-lab/issues/29), task 13 of F2b. Touches sensitive paths
(`apps/web/src/server/auth/oidc.ts`, `oidc-http.ts` and the route `app/api/auth/oidc/start`). It adds
no migration and no dependency. Changes one point of
[ADR 0117](0117-signing-in-again-before-viewing-and-closing-sessions.md). What is marked as a proposal
was not asked for.

## Context

The keys (ADR 0259), the door (ADR 0262), the switch and the activity (ADR 0281) existed, but no screen
created a key, so nobody could connect an agent. The condition is that someone who does not know the
project connects theirs by following only the screen.

## Decision

**1. It all lives in Settings → Agents, and asks for `agent.configure`.** The action checks it, not only
the screen, besides what `createAgentKey` already asks for (`agent.use`). A key is still of whoever
creates it and acts with their permissions: nobody creates one for another person. The list shows those
of everyone in the workspace, because whoever administers has to be able to cut any of them.

**2. The key is seen once.** It travels only in the response of the action and lives in the memory of
that page. Hiding it, reloading or leaving loses it. While it is there, the instructions already carry
it, so that nobody has to put the pieces together.

**3. The instructions name no client.** They give a block of configuration with the shape most MCP
clients read (`mcpServers`) and, for those that ask field by field, the address and the header. The
address comes from `APP_URL`. The screen says which agents do not work: those that only connect by
signing in.

**4. With the switch off, the panel says so before and after creating.** ADR 0281 asked for it. The
attempts of an agent with the switch off were listed as "Tool that does not exist"; now they say that
agents were turned off.

**5. Confirming who one is happens on the same screen.** Creating a key asks for it (ADR 0259). With the
password, the box of the account is reused. With the provider, the return always went to the account;
now the flow carries the screen that asked for it, and goes back there, also when the provider does not
confirm. It is sealed in the flow cookie like the rest and passes through `safeReturnPath`: only a path
of this app. A flow that does not say one goes to the account, as before.

**6. Each tool is named by the title of its manifest,** in the language of whoever looks, with the
internal name next to it. One that is no longer installed keeps the internal name.

## Proposals

- The terms: 7, 30, 90, 180 and 365 days, with 90 chosen.
- "Build pages" comes chosen among the scopes. It is what the product offers, and it cannot publish.
- The keys that expired or were revoked are folded under the active ones, until the cleanup deletes them
  (30 days, ADR 0259).

## What is assumed

- An attempt with the switch off counts as a use of the key: the door reads it before looking at the
  switch.
- Whoever loses `agent.configure` no longer sees their keys. They still belong to a member, so they keep
  working until they expire or someone who administers revokes them.

## What was left out

- Keys for whoever does not administer. `createAgentKey` allows it; what is missing is deciding whether
  each workspace wants it, and a place in the account.
- A button to revoke all of them at once (`revokeAllAgentGrants` exists). Turning off the switch already
  cuts everyone off.
- The notice of the live keys on changing the password (ADR 0259, decision 11), the default term by
  workspace and signing in from the agent (task 4).
