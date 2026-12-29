/**
 * The registry of widget types. The app builds one on starting and records each type there; from
 * then on nobody asks for a widget in particular: a type is asked for by its name and what it
 * declares is read.
 *
 * Recording a type checks it whole (`reviewWidgetDefinition`), without running anything of it:
 * neither the component load nor the conversions. A type with problems does not get in. The registry
 * keeps a copy of its own made with what was checked (`copyWidgetDefinition`), and validates the
 * options with a schema built from the frozen copy, which is data: no function of the author reaches
 * what validates, and what `get` and `require` deliver cannot change it.
 */
import { AppError } from "@mixto/core";
import type { z } from "zod";
import {
  copyWidgetDefinition,
  isWidgetOrigin,
  reviewWidgetDefinition,
  typeNameProblems,
  WIDGET_ORIGINS,
  type WidgetCopy,
  type WidgetDefinition,
  type WidgetManifest,
  type WidgetOrigin,
} from "./manifest";

/**
 * Cap of types in a registry. The F2 catalog has 49. On reaching it, `register` throws `conflict`
 * with `registry_full` and the type does not get in: none recorded before is discarded.
 */
export const WIDGET_REGISTRY_MAX = 500;

/** What validating the options of a widget gives: Zod's result, with the resolved options. */
export type WidgetOptionsParse = z.ZodSafeParseResult<unknown>;

export interface WidgetRegistry<Component = unknown> {
  /**
   * Records a type. Throws if it does not meet the contract, if its name is not of its space
   * (`origin`: an outside type is called `x-<author>-<type>`), if it is already taken or if it does
   * not fit. Whoever builds the registry knows where each package comes from (task 9): they always
   * say it, there is no default value, and a space that is not of `WIDGET_ORIGINS` throws
   * `unknown_widget_origin`.
   */
  register(definition: WidgetDefinition<Component>, origin: WidgetOrigin): void;
  /** The recorded copy of the type with that name, all frozen, or `undefined`. */
  get(type: string): WidgetDefinition<Component> | undefined;
  /** The type with that name. Throws `not_found` if it is not recorded. */
  require(type: string): WidgetDefinition<Component>;
  /**
   * Validates the options of a widget with the schema of that version of the type, built from its
   * frozen copy. `undefined` if the type or the version are not there. It is what the page check
   * uses.
   */
  parseOptions(type: string, typeVersion: number, options: unknown): WidgetOptionsParse | undefined;
  /** The recorded manifests, sorted by type. */
  list(): readonly WidgetManifest[];
}

export function createWidgetRegistry<Component = unknown>(): WidgetRegistry<Component> {
  const types = new Map<string, WidgetCopy<Component>>();
  const require = (type: string) => {
    const copy = types.get(type);
    if (!copy) {
      throw new AppError("not_found", "That widget type is not registered", {
        details: { reason: "unknown_widget_type" },
      });
    }
    return copy.definition;
  };
  return Object.freeze({
    register(definition: WidgetDefinition<Component>, origin: WidgetOrigin) {
      // A value that arrives from a JSON (`"externo"`, `undefined`) does not get in as from the
      // catalog.
      if (!isWidgetOrigin(origin)) {
        throw new AppError("validation_failed", "The widget origin is not known", {
          details: { reason: "unknown_widget_origin", allowed: [...WIDGET_ORIGINS] },
        });
      }
      // It is checked here: what arrives may not have gone through the suite.
      const { problems, reviewed } = reviewWidgetDefinition(definition);
      // The name comes from what was checked, not from reading the definition again.
      const all = reviewed
        ? [...problems, ...typeNameProblems(reviewed.manifest.type, origin)]
        : problems;
      if (all.length > 0 || !reviewed) {
        throw new AppError("validation_failed", "The widget type does not meet the contract", {
          details: { reason: "invalid_widget", problems: all },
        });
      }
      const { type } = reviewed.manifest;
      if (types.has(type)) {
        throw new AppError("conflict", `A widget type "${type}" is already registered`, {
          details: { reason: "duplicate_widget_type", type },
        });
      }
      if (types.size >= WIDGET_REGISTRY_MAX) {
        throw new AppError("conflict", "The widget registry is full", {
          details: { reason: "registry_full", maximum: WIDGET_REGISTRY_MAX },
        });
      }
      types.set(type, copyWidgetDefinition(definition, reviewed));
    },
    get(type: string) {
      return types.get(type)?.definition;
    },
    require,
    parseOptions(type: string, typeVersion: number, options: unknown) {
      return types.get(type)?.validators.get(typeVersion)?.safeParse(options);
    },
    list() {
      return [...types.values()]
        .map((d) => d.definition.manifest)
        .sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
    },
  });
}
