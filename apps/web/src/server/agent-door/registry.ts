/**
 * Las herramientas que la app ofrece a un agente de afuera (ADR 0262).
 *
 * Este archivo no nombra ninguna. Cada herramienta es una carpeta `server/agent-tools/<nombre>/`
 * cuyo `index.ts` exporta `tool`; `agent-tools-generated/server.ts` (que se genera en cada build,
 * prueba y arranque de desarrollo, y no se sube) las importa. Sumar una es crear su carpeta.
 */
import { createToolRegistry, type ToolDefinition, type ToolRegistry } from "@mixto/tools";
import { INSTALLED_TOOLS } from "../../agent-tools-generated/server";
import type { AgentToolServices } from "./services";

export interface InstalledTool {
  /** El nombre de su carpeta, que es el de la herramienta. */
  readonly folder: string;
  readonly definition: ToolDefinition<
    ToolDefinition["input"],
    ToolDefinition["output"],
    AgentToolServices
  >;
}

/**
 * Arma el registro con las herramientas instaladas. Una que no cumple el contrato, o que no se
 * llama como su carpeta, es un error que la nombra: nunca se salta en silencio.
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
 * El registro de la instalación, uno por proceso. Si ya hay uno en el proceso, se usa ese: los
 * recorridos de punta a punta lo dejan armado con herramientas de mentira antes de que arranque la
 * app (`e2e/herramientas-de-prueba.ts`), sin que la app lleve código de prueba.
 */
export function getToolRegistry(): ToolRegistry<AgentToolServices> {
  if (!holder.__mixtoToolRegistry) holder.__mixtoToolRegistry = buildToolRegistry();
  return holder.__mixtoToolRegistry;
}
