/**
 * El registro de tipos de widget. La app arma uno al arrancar y anota ahí cada tipo; desde
 * entonces nadie pregunta por un widget en particular: se pide un tipo por su nombre y se lee lo
 * que declara.
 *
 * Anotar un tipo lo revisa entero (`reviewWidgetDefinition`), sin ejecutar nada de él: ni la carga
 * del componente ni las conversiones. Un tipo con problemas no entra. El registro guarda una copia
 * propia hecha con lo revisado (`copyWidgetDefinition`), y valida las opciones con un esquema armado
 * desde la copia congelada, que es datos: ninguna función del autor llega a lo que valida, y lo que
 * entregan `get` y `require` no lo puede cambiar.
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
 * Tope de tipos en un registro. El catálogo de F2 tiene 49. Al llegar, `register` lanza
 * `conflict` con `registry_full` y el tipo no entra: no se descarta ninguno anotado antes.
 */
export const WIDGET_REGISTRY_MAX = 500;

/** Lo que da validar las opciones de un widget: el resultado de Zod, con las opciones resueltas. */
export type WidgetOptionsParse = z.ZodSafeParseResult<unknown>;

export interface WidgetRegistry<Component = unknown> {
  /**
   * Anota un tipo. Lanza si no cumple el contrato, si su nombre no es de su espacio (`origin`: un
   * tipo de afuera se llama `x-<autor>-<tipo>`), si ya está tomado o si no cabe. Quien arma el
   * registro sabe de dónde viene cada paquete (tarea 9): lo dice siempre, no hay valor por defecto,
   * y un espacio que no es de `WIDGET_ORIGINS` lanza `unknown_widget_origin`.
   */
  register(definition: WidgetDefinition<Component>, origin: WidgetOrigin): void;
  /** La copia anotada del tipo con ese nombre, toda congelada, o `undefined`. */
  get(type: string): WidgetDefinition<Component> | undefined;
  /** El tipo con ese nombre. Lanza `not_found` si no está anotado. */
  require(type: string): WidgetDefinition<Component>;
  /**
   * Valida las opciones de un widget con el esquema de esa versión del tipo, armado desde su copia
   * congelada. `undefined` si el tipo o la versión no están. Es lo que usa la revisión de la página.
   */
  parseOptions(type: string, typeVersion: number, options: unknown): WidgetOptionsParse | undefined;
  /** Los manifiestos anotados, ordenados por tipo. */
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
      // Un valor que llega de un JSON (`"externo"`, `undefined`) no entra como del catálogo.
      if (!isWidgetOrigin(origin)) {
        throw new AppError("validation_failed", "The widget origin is not known", {
          details: { reason: "unknown_widget_origin", allowed: [...WIDGET_ORIGINS] },
        });
      }
      // Se revisa aquí: lo que llega pudo no pasar por la suite.
      const { problems, reviewed } = reviewWidgetDefinition(definition);
      // El nombre sale de lo revisado, no de leer la definición otra vez.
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
