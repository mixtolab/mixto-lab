/**
 * Variables de contexto: datos de quién pregunta y de su espacio de trabajo que la consulta
 * puede usar, como `{{user.email}}`. Las pone siempre el servidor, nunca el navegador: con
 * ellas se filtra por persona, y por eso entran a la llave de caché.
 *
 * - `user.email`: el correo de quien pregunta (texto).
 * - `user.groups`: los nombres de sus grupos en el espacio (lista de textos, en orden).
 * - `workspace.timezone`: la zona horaria del espacio (texto IANA).
 * - `now`: el instante de la consulta, en UTC y al segundo.
 */
import type { CommonValue, ParamType } from "@mixto/connectors";
import { AppError } from "@mixto/core";
import { calendarDateIn } from "./dates";

export const CONTEXT_VARIABLES = [
  "user.email",
  "user.groups",
  "workspace.timezone",
  "now",
] as const;
export type ContextVariable = (typeof CONTEXT_VARIABLES)[number];

export function isContextVariable(value: unknown): value is ContextVariable {
  return typeof value === "string" && (CONTEXT_VARIABLES as readonly string[]).includes(value);
}

/** Los primeros tramos que no puede usar un parámetro: son de las variables de contexto. */
export const RESERVED_NAMES = ["user", "workspace", "now"] as const;

/**
 * La primera posición de un carácter nulo o de una mitad suelta de un par Unicode, o -1. Un
 * carácter nulo corta el texto en algunas fuentes, y un texto roto no se puede mandar tal cual.
 */
export function brokenTextAt(text: string): number {
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === 0) return at;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(at + 1);
      if (next >= 0xdc00 && next <= 0xdfff) at += 1;
      else return at;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return at;
    }
  }
  return -1;
}

/** Lo que el servidor sabe de quien pregunta. Se arma en el servidor para cada consulta. */
export interface QueryContext {
  readonly user: {
    readonly email: string;
    /** Nombres de sus grupos en el espacio de trabajo. */
    readonly groups: readonly string[];
  };
  readonly workspace: {
    /** Zona horaria IANA del espacio. Decide qué día es hoy. */
    readonly timezone: string;
    /** Primer día de la semana: 1 lunes ... 7 domingo. */
    readonly weekStart: number;
  };
  /** El instante de la consulta. */
  readonly now: Date;
}

/** Un valor con su tipo, listo para viajar como parámetro (sin el nombre que pone el motor). */
export type TypedValue = {
  [T in ParamType]: { readonly type: T; readonly value: CommonValue<T> };
}[ParamType];

/** El instante sin fracción de segundo, en UTC, en la forma del tipo `datetime`. */
function instantText(now: Date): string {
  if (Number.isNaN(now.getTime())) {
    throw new AppError("internal", "The query context has an invalid instant");
  }
  return `${now.toISOString().slice(0, 19)}Z`;
}

function sameOrder(groups: readonly string[]): string[] {
  // El orden de los grupos no dice nada: ordenados, la misma persona da siempre lo mismo.
  return [...new Set(groups)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Los valores de una variable de contexto. `user.groups` es una lista: puede traer varios
 * valores o ninguno.
 */
export function contextValues(variable: ContextVariable, context: QueryContext): TypedValue[] {
  switch (variable) {
    case "user.email":
      return [{ type: "text", value: context.user.email }];
    case "user.groups":
      return sameOrder(context.user.groups).map((group) => ({ type: "text", value: group }));
    case "workspace.timezone":
      return [{ type: "text", value: context.workspace.timezone }];
    case "now":
      return [{ type: "datetime", value: instantText(context.now) }];
  }
}

/** Revisa el contexto antes de usarlo: un contexto mal armado es un error del servidor. */
export function assertQueryContext(context: QueryContext): void {
  const { user, workspace } = context;
  const ok =
    typeof user.email === "string" &&
    Array.isArray(user.groups) &&
    user.groups.every((group) => typeof group === "string") &&
    Number.isInteger(workspace.weekStart) &&
    workspace.weekStart >= 1 &&
    workspace.weekStart <= 7 &&
    context.now instanceof Date &&
    !Number.isNaN(context.now.getTime());
  if (!ok) throw new AppError("internal", "The query context is incomplete");
  // Una zona que no existe falla aquí, antes de tocar la fuente.
  calendarDateIn(workspace.timezone, context.now);
}

/** Qué día es hoy para este contexto. */
export function todayOf(context: QueryContext): string {
  return calendarDateIn(context.workspace.timezone, context.now);
}
