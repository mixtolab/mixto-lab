# Agent tools

Each tool the app offers to an agent is a folder in here with its `index.ts`, which exports `tool`
(ADR 0258 and 0262). The folder has the same name as the tool. To add one, create its folder: no
file outside it changes.

```ts
import { defineTool } from "@mixto/tools";
import type { AgentToolServices } from "../../agent-door/services";

export const tool = defineTool<AgentToolServices>()({
  /* manifest, input, output, run */
});
```

Only the generated registry imports a tool; `scripts/check-deps.mjs` checks it. Nothing else calls
its `run`: tools are executed by `runTool`, with their permissions, limits and logging.

A tool that reads data asks for it as an agent (ADR 0271): rows with `runQuery` and
`origin: "agent"`, and everything else with `runAgentShapes` (`server/agent-data.ts`). Never with
`runShapedQuery`. What the tools share is in `agent-door/data.ts`, and their test harness in
`agent-door/testing/data-world.ts`. A new tool is also added to `agent-door/leaks.test.ts`.
