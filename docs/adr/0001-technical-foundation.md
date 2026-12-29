# 0001. Technical foundation

Date: 2026-11-17. Status: accepted.

## Decision

- Strict TypeScript on Node 24 LTS, a single language for interface, server, connectors and agent.
- Monorepo with pnpm and Turborepo: six packages (`core`, `db`, `platform`, `connectors`,
  `widgets`, `agent`) and one app (`apps/web`).
- The internal packages export their TypeScript code directly (`exports: ./src/index.ts`);
  the app transpiles them. There is no build step per package.
- Next.js with App Router and React 19 for the app.
- Biome for lint and format: a single tool, fast, without plugins.
- Vitest for unit tests.
- A dependency rule of its own (`scripts/check-deps.mjs`): `core` imports nobody, nobody
  imports the app, and each import between packages is declared.

## Why

A single language and a shared contract (`core`) between the app, the connectors and the agent.
Separate packages allow testing each piece in isolation. Exporting the source code avoids
intermediate builds that go out of sync.
