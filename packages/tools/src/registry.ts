/**
 * El registro de herramientas. La app arma uno al arrancar y anota ahí cada herramienta; desde
 * entonces nadie pregunta por una en particular: quien atiende a un agente lista las que esa
 * persona puede usar y ejecuta la que el agente nombra.
 *
 * Anotar una herramienta la revisa entera, sin ejecutarla. Lo que el registro guarda del
 * manifiesto es una copia: cambiar el original después no cambia permisos, efecto ni topes.
 */
import { type Actor, AppError, can, PERMISSIONS, type ResourceFor } from "@mixto/core";
import type { z } from "zod";
import {
  publishedSchema,
  reviewToolDefinition,
  scopeAllows,
  TOOL_BASE_PERMISSION,
  type ToolDefinition,
  type ToolEffect,
  type ToolManifest,
  type ToolPermission,
  type ToolScope,
  type ToolText,
} from "./manifest";
import { okReplySchema } from "./reply";
import { RUNNER } from "./runner";

/** Tope de herramientas en un registro. Al llegar, `register` lanza y no se descarta ninguna. */
export const TOOL_REGISTRY_MAX = 200;

/** Por quién se actúa, y con qué alcance. Se vuelve a leer en cada llamada. */
export interface ToolCaller {
  /** La persona, con sus permisos de este momento. */
  readonly actor: Actor;
  /** Lo que esa persona le entregó a este agente. */
  readonly scope: ToolScope;
  /** La llave o la aprobación con que entró. Nulo para el agente de la propia app. */
  readonly grantId: string | null;
}

/** Una herramienta en datos llanos, como se le muestra a un agente. */
export interface ToolDescription {
  readonly name: string;
  readonly title: ToolText;
  readonly description: string;
  readonly effect: ToolEffect;
  /** JSON Schema (2020-12) de la entrada. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** JSON Schema de una respuesta buena, con su envoltura. */
  readonly outputSchema: Readonly<Record<string, unknown>>;
}

type AnyDefinition<Services> = ToolDefinition<z.ZodType, z.ZodType, Services>;

/** Una herramienta anotada. Congelada. No trae `run`: a una herramienta la ejecuta `runTool`. */
export interface RegisteredTool<Services> {
  readonly manifest: ToolManifest;
  readonly definition: Omit<AnyDefinition<Services>, "run">;
  readonly description: ToolDescription;
}

export interface ToolRegistry<Services> {
  /** Anota una herramienta. Lanza si no cumple el contrato, si se repite o si no cabe. */
  register(definition: ToolDefinition<z.ZodType, z.ZodType, Services>): void;
  get(name: string): RegisteredTool<Services> | undefined;
  /** Todas, por nombre. Para una persona que administra, no para un agente. */
  list(): readonly ToolDescription[];
  /**
   * Las que este agente puede usar, siempre en el mismo orden: su ámbito alcanza y la persona tiene
   * cada permiso. Lo que no está aquí no se le ofrece.
   */
  offered(caller: ToolCaller): readonly ToolDescription[];
  /** Solo para `runTool`, dentro de este paquete. */
  readonly [RUNNER]: (name: string) => AnyDefinition<Services>["run"] | undefined;
}

/** El primer permiso que le falta a la persona para usar la herramienta, o nada. */
export function missingPermission(actor: Actor, manifest: ToolManifest): ToolPermission | null {
  for (const permission of new Set<ToolPermission>([
    TOOL_BASE_PERMISSION,
    ...manifest.permissions,
  ])) {
    // Sobre el conjunto del espacio: el objeto en particular lo comprueba el servicio que lo lee.
    const resource = { type: PERMISSIONS[permission].on, workspaceId: actor.workspaceId };
    if (!can(actor, permission, resource as ResourceFor<typeof permission>)) return permission;
  }
  return null;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function describe(
  manifest: ToolManifest,
  definition: Pick<ToolDefinition<z.ZodType, z.ZodType>, "input" | "output">,
): ToolDescription {
  return {
    name: manifest.name,
    title: manifest.title,
    description: manifest.description,
    effect: manifest.effect,
    inputSchema: publishedSchema(definition.input, "input"),
    outputSchema: publishedSchema(okReplySchema(definition.output), "output"),
  };
}

export function createToolRegistry<Services>(): ToolRegistry<Services> {
  const tools = new Map<string, RegisteredTool<Services>>();
  const runners = new Map<string, AnyDefinition<Services>["run"]>();
  const sorted = () =>
    [...tools.values()].sort((a, b) => (a.manifest.name < b.manifest.name ? -1 : 1));

  return Object.freeze({
    register(definition: ToolDefinition<z.ZodType, z.ZodType, Services>) {
      const { problems, manifest } = reviewToolDefinition(definition);
      if (!manifest) {
        throw new AppError("validation_failed", "The tool does not meet the contract", {
          details: { reason: "invalid_tool", problems },
        });
      }
      const { name } = manifest;
      if (tools.has(name)) {
        throw new AppError("conflict", `A tool "${name}" is already registered`, {
          details: { reason: "duplicate_tool", tool: name },
        });
      }
      if (tools.size >= TOOL_REGISTRY_MAX) {
        throw new AppError("conflict", "The tool registry is full", {
          details: { reason: "registry_full", maximum: TOOL_REGISTRY_MAX },
        });
      }
      deepFreeze(manifest);
      const { input, output, screen } = definition;
      const run = definition.run.bind(definition);
      const copy = Object.freeze({
        manifest,
        input,
        output,
        ...(screen ? { screen: Object.freeze({ ...screen }) } : {}),
      });
      const description = deepFreeze(describe(manifest, copy));
      tools.set(name, Object.freeze({ manifest, definition: copy, description }));
      runners.set(name, run);
    },
    get(name: string) {
      return tools.get(name);
    },
    list() {
      return sorted().map((tool) => tool.description);
    },
    offered(caller: ToolCaller) {
      return sorted()
        .filter(
          ({ manifest }) =>
            scopeAllows(caller.scope, manifest.effect) &&
            missingPermission(caller.actor, manifest) === null,
        )
        .map((tool) => tool.description);
    },
    [RUNNER](name: string) {
      return runners.get(name);
    },
  });
}
