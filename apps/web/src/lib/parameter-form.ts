/**
 * Piezas puras del panel de parámetros del editor: qué parámetros nombra la consulta, cómo se
 * crea uno nuevo de cada tipo y cómo se pasa entre el texto de un campo y el valor guardado.
 */
import {
  checkDatasetDefinition,
  type DatasetParameter,
  type DatasetParameterType,
  type DatasetProblem,
  datasetDefinitionSchema,
  RESERVED_PARAMETER_NAMES,
} from "@mixto/core";
import { textContextAt } from "./sql-autocomplete";

/** `{{nombre}}`, o `{{nombre.from}}` y `{{nombre.to}}` para los extremos de un rango de fechas. */
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]{0,39})(?:\.[a-z_]+)?\s*\}\}/g;

/**
 * Los parámetros que la consulta nombra con `{{nombre}}` (o `{{nombre.from}}`), en orden y sin repetir. No cuenta lo
 * que está dentro de un texto entre comillas ni de un comentario, ni las variables del contexto.
 */
export function referencedParameters(query: string): string[] {
  const seen = new Set<string>();
  const reserved = new Set<string>(RESERVED_PARAMETER_NAMES);
  for (const match of query.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name === undefined || reserved.has(name) || seen.has(name)) continue;
    if (textContextAt(query, match.index) !== "code") continue;
    seen.add(name);
  }
  return [...seen];
}

/** Los nombrados en la consulta que el dataset aún no declara. */
export function undeclaredParameters(
  query: string,
  declared: readonly { name: string }[],
): string[] {
  const known = new Set(declared.map((p) => p.name));
  return referencedParameters(query).filter((name) => !known.has(name));
}

/** Un nombre libre para un parámetro nuevo: `parametro`, `parametro_2`, ... */
export function freeParameterName(declared: readonly { name: string }[], base = "param"): string {
  const taken = new Set(declared.map((p) => p.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const name = `${base}_${n}`;
    if (!taken.has(name)) return name;
  }
}

/** Un parámetro nuevo de ese tipo, con todo en su valor vacío. */
export function newParameter(type: DatasetParameterType, name: string): DatasetParameter {
  const common = { name, label: null, required: false };
  switch (type) {
    case "text":
      return {
        ...common,
        type,
        default: null,
        validation: { minLength: null, maxLength: null },
      };
    case "number":
      return {
        ...common,
        type,
        default: null,
        validation: { min: null, max: null, integer: false },
      };
    case "boolean":
      return { ...common, type, default: null };
    case "date":
      return { ...common, type, default: null, validation: { min: null, max: null } };
    case "date_range":
      return { ...common, type, default: null, validation: { maxDays: null }, column: null };
    case "list":
      return {
        ...common,
        type,
        itemType: "text",
        default: null,
        validation: { maxItems: null },
      };
    case "choice":
      return { ...common, type, options: [{ value: "valor", label: null }], default: null };
  }
}

/** Cambia el tipo de un parámetro y conserva lo que no depende del tipo: nombre, etiqueta, obligatoriedad. */
export function changeParameterType(
  parameter: DatasetParameter,
  type: DatasetParameterType,
): DatasetParameter {
  if (parameter.type === type) return parameter;
  const fresh = newParameter(type, parameter.name);
  return { ...fresh, label: parameter.label, required: parameter.required };
}

// ── Del texto de un campo al valor guardado, y de vuelta ────────────────────────────────

/** Un número escrito en un campo, o `null` si está vacío o no es un número. */
export function parseNumberText(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Un entero no negativo escrito en un campo, o `null`. */
export function parseCountText(text: string): number | null {
  const value = parseNumberText(text);
  return value !== null && Number.isInteger(value) && value >= 0 ? value : null;
}

/** Las opciones de una lista, una por línea: `valor` o `valor | etiqueta`. */
export function parseOptionsText(text: string): { value: string; label: string | null }[] {
  const out: { value: string; label: string | null }[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    const at = line.indexOf("|");
    const value = (at === -1 ? line : line.slice(0, at)).trim();
    const label = at === -1 ? "" : line.slice(at + 1).trim();
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label: label === "" ? null : label });
  }
  return out;
}

export function optionsToText(options: readonly { value: string; label: string | null }[]): string {
  return options.map((o) => (o.label === null ? o.value : `${o.value} | ${o.label}`)).join("\n");
}

/** Los elementos de una lista escritos separados por coma. Con `number`, lo que no es número se descarta. */
export function parseListText(text: string, itemType: "text" | "number"): (string | number)[] {
  const parts = text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (itemType === "text") return parts;
  return parts.map(parseNumberText).filter((value): value is number => value !== null);
}

export function listToText(items: readonly (string | number)[]): string {
  return items.join(", ");
}

// ── Los valores con que se corre una consulta ───────────────────────────────────────────

/** Lo que la persona escribió para un parámetro al correr: un texto, o dos fechas para un rango. */
export type RunInput = string | { from: string; to: string };
export type RunInputs = Record<string, RunInput>;

export interface RunParams {
  /** Solo los parámetros con valor: los vacíos quedan fuera y el motor usa su valor por defecto. */
  params: Record<string, unknown>;
  /** Obligatorios sin valor ni valor por defecto. */
  missing: string[];
  /**
   * Con valor, pero que no se puede leer: un número que no es número, un rango con un solo
   * extremo o que termina antes de empezar, una lista de números con algo que no lo es.
   */
  invalid: string[];
}

/** Los elementos de una lista de números, o `null` si alguno no es un número. */
function numberItems(text: string): number[] | null {
  const out: number[] = [];
  for (const part of text.split(",")) {
    if (part.trim() === "") continue;
    const value = parseNumberText(part);
    if (value === null) return null;
    out.push(value);
  }
  return out;
}

/**
 * Arma los valores de una ejecución en la forma que lee el motor de consultas (ADR 0030): un
 * texto, un número, sí o no, una fecha `AAAA-MM-DD`, una lista como arreglo y un rango de
 * fechas como `{kind: "fixed", from, to}`. Nada se descarta en silencio: lo que la persona
 * escribió y no se puede leer se nombra en `invalid`, y no se ejecuta.
 */
export function buildRunParams(
  parameters: readonly DatasetParameter[],
  inputs: RunInputs,
): RunParams {
  const params: Record<string, unknown> = {};
  const missing: string[] = [];
  const invalid: string[] = [];
  for (const p of parameters) {
    const raw = inputs[p.name];
    let value: unknown;
    let unreadable = false;
    if (raw !== undefined && typeof raw === "object") {
      if (p.type === "date_range" && (raw.from !== "" || raw.to !== "")) {
        if (raw.from === "" || raw.to === "" || raw.from > raw.to) unreadable = true;
        else value = { kind: "fixed", from: raw.from, to: raw.to };
      }
    } else if (raw !== undefined && raw.trim() !== "") {
      switch (p.type) {
        case "number": {
          const n = parseNumberText(raw);
          if (n === null) unreadable = true;
          else value = n;
          break;
        }
        case "boolean":
          value = raw === "true";
          break;
        case "list": {
          const items = p.itemType === "number" ? numberItems(raw) : parseListText(raw, "text");
          if (items === null) unreadable = true;
          else if (items.length > 0) value = items;
          break;
        }
        case "date_range":
          break;
        default:
          value = raw;
      }
    }
    if (unreadable) invalid.push(p.name);
    else if (value !== undefined) params[p.name] = value;
    else if (p.required && p.default === null) missing.push(p.name);
  }
  return { params, missing, invalid };
}

// ── Los problemas de la definición ──────────────────────────────────────────────────────

/** Dónde está un problema del esquema, escrito como lo escribe `checkDatasetDefinition`. */
function problemPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const part of path) {
    if (typeof part === "number") out += `[${part}]`;
    else out += out === "" ? String(part) : `.${String(part)}`;
  }
  return out;
}

/**
 * Todo lo que impide guardar la definición, con el lugar de cada problema: lo que el esquema
 * rechaza (un nombre con mayúsculas, una fecha fija sin fecha, una opción sin opciones) y lo
 * que revisa `checkDatasetDefinition`. Así el panel puede decirlo junto al parámetro, y no solo
 * que "hay errores". Lo que rechaza el esquema sale como `invalid_name` o `invalid_value`.
 */
export function definitionProblems(definition: unknown): DatasetProblem[] {
  const parsed = datasetDefinitionSchema.safeParse(definition);
  if (parsed.success) return checkDatasetDefinition(parsed.data);
  return parsed.error.issues.map((issue) => ({
    path: problemPath(issue.path),
    problem: issue.path.at(-1) === "name" ? "invalid_name" : "invalid_value",
  }));
}
