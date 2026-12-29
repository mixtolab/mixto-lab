/**
 * The tools the app offers to an outside agent (ADR 0262).
 *
 * This file names none. Each tool is a folder `server/agent-tools/<name>/` whose `index.ts` exports
 * `tool`; `agent-tools-generated/server.ts` (which is generated on every build, test and
 * development start, and is not committed) imports them. Adding one is creating its folder.
 */
import { createToolRegistry, type ToolDefinition, type ToolRegistry } from "@mixto/tools";
import { INSTALLED_TOOLS } from "../../agent-tools-generated/server";
import type { AgentToolServices } from "./services";

export interface InstalledTool {
  /** The name of its folder, which is that of the tool. */
  readonly folder: string;
  readonly definition: ToolDefinition<
    ToolDefinition["input"],
    ToolDefinition["output"],
    AgentToolServices
  >;
}

/**
 * Builds the registry with the installed tools. One that does not meet the contract, or that is not
 * named like its folder, is an error that names it: it is never skipped in silence.
 */
export function buildToolRegistry(
  installed: readonly InstalledTool[] = INSTALLED_TOOLS,
): ToolRegistry<AgentToolServices> {
  const registry = createToolRegistry<AgentToolServices>();
  for (const { folder, definition } of installed) {
    if (definition.manifest.name !== folder) {
      throw new Error(
        `server/agent-tools/${folder}: la herramienta se llama "${definition.manifest.name}"; la carpeta y el nombre tienen que ser iguales`,
      );
    }
    registry.register(definition);
  }
  return registry;
}

const holder = globalThis as typeof globalThis & {
  __mixtoToolRegistry?: ToolRegistry<AgentToolServices>;
};

/**
 * The registry of the installation, one per process. If there is already one in the process, that
 * one is used: the end-to-end walkthroughs leave it built with fake tools before the app starts
 * (`e2e/herramientas-de-prueba.ts`), without the app carrying test code.
 */
export function getToolRegistry(): ToolRegistry<AgentToolServices> {
  if (!holder.__mixtoToolRegistry) holder.__mixtoToolRegistry = buildToolRegistry();
  return holder.__mixtoToolRegistry;
}
