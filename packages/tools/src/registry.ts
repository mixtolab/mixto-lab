/**
 * The tool registry. The app builds one on starting and records each tool there; from then on
 * nobody asks for one in particular: whoever serves an agent lists those that person can use and
 * runs the one the agent names.
 *
 * Recording a tool checks it whole, without running it. What the registry keeps of the manifest is
 * a copy: changing the original afterwards does not change permissions, effect or caps.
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

/** Cap of tools in a registry. On reaching it, `register` throws and none is discarded. */
export const TOOL_REGISTRY_MAX = 200;

/** On whose behalf one acts, and with what scope. It is read again on each call. */
export interface ToolCaller {
  /** The person, with their permissions of this moment. */
  readonly actor: Actor;
  /** What that person gave this agent. */
  readonly scope: ToolScope;
  /** The key or the approval it came in with. Null for the app's own agent. */
  readonly grantId: string | null;
}

/** A tool in plain data, as it is shown to an agent. */
export interface ToolDescription {
  readonly name: string;
  readonly title: ToolText;
  readonly description: string;
  readonly effect: ToolEffect;
  /** JSON Schema (2020-12) of the input. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** JSON Schema of a good response, with its envelope. */
  readonly outputSchema: Readonly<Record<string, unknown>>;
}

type AnyDefinition<Services> = ToolDefinition<z.ZodType, z.ZodType, Services>;

/** A recorded tool. Frozen. It does not bring `run`: a tool is run by `runTool`. */
export interface RegisteredTool<Services> {
  readonly manifest: ToolManifest;
  readonly definition: Omit<AnyDefinition<Services>, "run">;
  readonly description: ToolDescription;
}

export interface ToolRegistry<Services> {
  /**
   * Records a tool. Throws if it does not meet the contract, if it is repeated or if it does not
   * fit.
   */
  register(definition: ToolDefinition<z.ZodType, z.ZodType, Services>): void;
  get(name: string): RegisteredTool<Services> | undefined;
  /** All of them, by name. For a person who administers, not for an agent. */
  list(): readonly ToolDescription[];
  /**
   * Those this agent can use, always in the same order: its scope is enough and the person has each
   * permission. What is not here is not offered to it.
   */
  offered(caller: ToolCaller): readonly ToolDescription[];
  /** Only for `runTool`, inside this package. */
  readonly [RUNNER]: (name: string) => AnyDefinition<Services>["run"] | undefined;
}

/** The first permission the person lacks to use the tool, or nothing. */
export function missingPermission(actor: Actor, manifest: ToolManifest): ToolPermission | null {
  for (const permission of new Set<ToolPermission>([
    TOOL_BASE_PERMISSION,
    ...manifest.permissions,
  ])) {
    // On the whole workspace: the particular object is checked by the service that reads it.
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
