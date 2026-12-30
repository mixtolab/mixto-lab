# 0262. The agents' door: an MCP server over HTTP

Phase and task: F2b · 3

Date: 27-Dec-2026. Status: in force. Task 3 of F2b. Touches sensitive paths (`packages/tools/src/`,
`apps/web/src/server/auth/`) and adds to the list `server/agent-door/`, `server/agent-tools/` and
`app/api/mcp/`. It adds no migrations. What is marked as a proposal was not asked for by the plan.

## Context

The plan asks that the app expose an access point over HTTP at its own address, that the person's
agent connect with its key, list the tools and call one. It has to work in
server mode and in serverless, without code for any provider, and without any server
file naming a tool.

## Decision

**1. `POST /api/mcp`, with the official SDK of the protocol.** The app uses
`@modelcontextprotocol/server` 2.6.0 and the tests, the reference client
`@modelcontextprotocol/client` 2.6.0 (both Apache 2.0, pinned version). It is a dependency the
plan did not name: writing the protocol by hand is reimplementing two of its eras. The SDK serves the
2026-07-28 revision, without sessions, and those of 2025, with the `initialize` greeting.

**2. Each request is served on its own.** There is no protocol session or memory between requests, so
it works with several instances and in serverless. No lasting connections are opened
(`subscriptions/listen` is rejected) and the list of tools goes with `ttlMs: 0` and private.

**3. The order: origin, key, body, protocol.** A browser request from another site is
rejected. The key travels only in `Authorization: Bearer`; the session cookie is not looked at. Without a key,
or with a badly written, unknown, expired or revoked one, the answer is the same 401. The body is
read afterwards, up to 4 MB. Batches (several messages in one request) are not accepted.

**4. Who calls is read again at each step.** The door reads the key when the request comes in and
`runTool` reads it again on executing (ADR 0259). The list comes out of `registry.offered`, which already asks for
`agent.use`, the scope and the person's permissions. The titles go in the person's language, that
of their workspace or the one the agent asks for.

**5. What the agent receives.** The schemas go as they are, with their `$schema`. The result is the text
that `runTool` measured, and the same object as `structuredContent`; with `ok: false` it carries `isError`. What
is drawn in the app (`screen`) does not go out through the door, so it needs no cap of its own here.
A failure of the app answers "Internal error", without its message.

**6. Limits, with what already exists (`auth_throttle`).**

- Keys that are not valid: 100 every 15 minutes per address, only if the installation said which
  header it comes from (ADR 0133). The key is looked up first: the valid one gets in and is not counted, so
  whoever shares an address with others (hosted agents go out through those of their provider) does not
  leave them out, and many good requests at once are not held back. The one that is not valid is counted and, past
  the cap, receives 429 instead of 401.
- Calls: per key and tool, with the `perMinute` that each one declares; 10 per minute for a
  name that does not exist.

**7. What is noted.** Until task 12, each call leaves two lines in the technical log
(start and end), without the input or values; the fingerprint of the input is an HMAC with a key derived from `AUTH_SECRET`
(`docs/security/key-inventory.md`).
Keys that are not valid, limits and the permissions that are denied to a call
(`authz.denied`, with `via: "agent"`) go to the security log, with a cap of lines.

**8. Adding a tool is creating its folder.** `server/agent-tools/<nombre>/index.ts` exports
`tool`, and the script that already gathers connectors and widgets builds `agent-tools-generated/server.ts`. A
folder without `index.ts`, or a tool that is not named like its folder, breaks the build or the
startup of the registry. There is none yet.

**9. Nobody else executes a tool.** ADR 0258 asked for a rule in `scripts/`. They are two things:
what the registry delivers (`get`) no longer brings `run`, so outside `packages/tools` it is not called
by accident (the mark with which `runTool` reaches it is `Symbol.for`: whoever writes it on purpose
gets there); and `scripts/check-deps.mjs` (in `pnpm lint`) only lets the folder of a tool be imported by
itself and the generated registry, and the generated registry only by
`server/agent-door/registry.ts`. The global registry (`__mixtoToolRegistry`) that that file builds is
written, besides it, only by the walks.

## What is assumed

- **Nobody can create a key from the app yet.** That is why the door, which the plan wants off
  in a new installation, today lets nobody in even though it has no switch. **Task 12
  has to bring the switch, off from the factory, before or together with the key screen (13).**
  If the screen got in first, an installation would be left with the door open without an
  administrator turning it on.
- **Without `CLIENT_IP_HEADER` there is no limit of attempts.** A key is 32 random bytes: it is not
  guessed. What is lost is the brake on whoever loads the database and the log, which stays bounded. For
  the same reason, the limit does not protect the keys: it bounds the noise.
- The per-minute limit is per key and not per person: whoever has several keys has a quota for
  each one.

**Proposals** (numbers that the plan did not ask for): 100 keys that are not valid every 15 minutes, 10 calls
per minute for a name that does not exist and 4 MB of body. They are fixed in `server/auth/policy.ts` and
`door.ts`; if an installation needs others, let task 12 make them settings, like those of
signing in with a provider.

## What was left out

Standard sign-in (task 4), real tools (5 to 9), resources and templates (11), call
table, caps per day and switch (12) and screens (13). Listing tools has no limit of
its own (proposal: that task 12 put it).

## For the tasks that follow

- **Tasks 5 to 9.** Each tool, in its folder of `server/agent-tools/`, with
  `defineTool<AgentToolServices>()`. They receive the database and the registry in `services`; if they need something
  else, it is added to `AgentToolServices` and to `host.ts`.
- **Which folder is a tool.** The one that has `index.ts`. One with code and without `index.ts` is an
  error; one with nothing of the product (empty, or only with tests and their helpers) is skipped. The gate
  (ADR 0119) runs the tests of a PR against the code of main, and there a new tool is
  only its side of the tests. The script uses the list of that side that the gate uses.
- **Task 4.** The door asks for `WWW-Authenticate: Bearer`; sign-in changes that header and
  `readAgentCaller`, not the rest.
- **Task 12.** `journal` of `host.ts` comes to write in its table; `limited` counts there.
