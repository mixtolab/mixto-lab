# 0001. Technical foundation

Phase and task: F0 · 1

Date: 2026-11-17. Status: accepted.

## Decision

- Strict TypeScript on Node 24 LTS, a single language for the interface, the server, the connectors and
  the agent.
- Monorepo with pnpm and Turborepo: six packages (`core`, `db`, `platform`, `connectors`,
  `widgets`, `agent`) and one app (`apps/web`).
- The internal packages export their TypeScript code directly (`exports: ./src/index.ts`);
  the app transpiles them. There is no build step per package.
- Next.js with App Router and React 19 for the app.
- Biome for linting and formatting: a single, fast tool with no plugins.
- Vitest for unit tests.
- Our own dependency rule (`scripts/check-deps.mjs`): `core` imports nothing, nothing imports the app,
  and every import between packages is declared.

## Why

A single language and a shared contract (`core`) between the app, the connectors and the agent. Separate
packages let each piece be tested in isolation. Exporting the source code avoids intermediate builds
that go out of sync.
