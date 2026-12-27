/**
 * El valor de cada variable al abrir una página (ADR 0178). La precedencia es fija: dirección web,
 * luego preferencia de la persona, luego valor por defecto de la página.
 *
 * La dirección web es una entrada de afuera: cada valor se revisa contra el tipo de su variable
 * (`parseVariableValue`). Uno que no calza vuelve al valor por defecto, no a la preferencia, y se
 * anota en `rejected` para decirlo. Nada de lo que llega puede romper la página. Solo existen las
 * variables que declara la versión publicada: lo demás se ignora y se anota en `unknown`.
 *
 * Corre en el servidor: trae `@mixto/core`, que el navegador no carga. Quien escribe la dirección
 * es `variables-url.ts`.
 */
import {
  DATE_PRESETS,
  defaultVariableValue,
  type Page,
  type PageVariable,
  type PageVariableValues,
  pageComparisonRuleNames,
  parseVariableValue,
} from "@mixto/core";
import {
  DEFAULT_PARAM,
  EMPTY_LIST_PARAM,
  isVariableParam,
  NULL_PARAM,
  VARIABLE_PREFIX,
} from "./variables-url";

export interface VariableResolution {
  readonly values: PageVariableValues;
  /** Variables de la página cuyo valor en la dirección no sirvió. */
  readonly rejected: readonly string[];
  /** La dirección nombra variables que la página no tiene. */
  readonly unknown: boolean;
}

export interface VariableSources {
  readonly query?: URLSearchParams;
  /** Lo recordado de la persona: nombre → valor guardado, sin revisar. */
  readonly preference?: Readonly<Record<string, unknown>> | null;
}

/** Lo que no es ningún valor: `parseVariableValue` lo rechaza con cualquier tipo. */
const NOT_A_VALUE = Symbol("not a value");

const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const WHOLE = /^[1-9]\d*$/;

const numberFrom = (text: string): unknown => (NUMBER.test(text) ? Number(text) : NOT_A_VALUE);

function rangeFrom(text: string): unknown {
  if (text.includes("..")) {
    const [from, to, ...rest] = text.split("..");
    return rest.length === 0 ? { kind: "fixed", from, to } : NOT_A_VALUE;
  }
  const parts = text.split(".");
  const preset = parts.shift();
  const previous = parts.at(-1) === "prev";
  if (previous) parts.pop();
  const [days, ...rest] = parts;
  if (rest.length > 0 || (days !== undefined && !WHOLE.test(days))) return NOT_A_VALUE;
  return { kind: "relative", preset, days: days === undefined ? null : Number(days), previous };
}

function comparisonFrom(text: string): unknown {
  const [kind, first, second, ...rest] = text.split(".");
  if (rest.length > 0) return NOT_A_VALUE;
  if (kind === "shift") {
    return first !== undefined && WHOLE.test(first)
      ? { kind, amount: Number(first), unit: second }
      : NOT_A_VALUE;
  }
  if (second !== undefined) return NOT_A_VALUE;
  if (kind === "rule") return { kind, name: first };
  return first === undefined ? { kind } : NOT_A_VALUE;
}

/** Lo que dicen los `v.<nombre>` de una variable, según su tipo. */
function rawFrom(declared: PageVariable, texts: readonly string[]): unknown {
  if (declared.type === "list") {
    return declared.itemType === "number" ? texts.map(numberFrom) : [...texts];
  }
  const [text, ...rest] = texts;
  if (text === undefined || rest.length > 0) return NOT_A_VALUE;
  switch (declared.type) {
    case "number":
      return numberFrom(text);
    case "boolean":
      return text === "true" ? true : text === "false" ? false : NOT_A_VALUE;
    case "date":
      return DATE_PRESETS.some((preset) => preset === text)
        ? { kind: "relative", preset: text }
        : { kind: "fixed", value: text };
    case "date_range":
      return rangeFrom(text);
    case "comparison":
      return comparisonFrom(text);
    default:
      return text;
  }
}

export function resolveVariables(
  page: Pick<Page, "variables" | "widgets">,
  { query = new URLSearchParams(), preference = null }: VariableSources = {},
): VariableResolution {
  const declared = page.variables;
  const rules = new Set(pageComparisonRuleNames(page));
  const nulls = new Set(query.getAll(NULL_PARAM));
  const empties = new Set(query.getAll(EMPTY_LIST_PARAM));
  const defaults = new Set(query.getAll(DEFAULT_PARAM));
  const rejected: string[] = [];
  const values = Object.entries(declared).map(([name, variable]) => {
    const texts = query.getAll(`${VARIABLE_PREFIX}${name}`);
    const forms = [texts.length > 0, nulls.has(name), empties.has(name), defaults.has(name)];
    const given = forms.filter(Boolean).length;
    if (given === 0) {
      if (variable.remember === true && preference && Object.hasOwn(preference, name)) {
        const kept = parseVariableValue(variable, preference[name], rules);
        if (kept.ok) return [name, kept.value] as const;
      }
      return [name, defaultVariableValue(variable)] as const;
    }
    // Dos maneras a la vez (un valor y «nada», por ejemplo) no dicen cuál vale.
    if (given === 1) {
      if (defaults.has(name)) return [name, defaultVariableValue(variable)] as const;
      const raw = nulls.has(name)
        ? null
        : empties.has(name)
          ? variable.type === "list"
            ? []
            : NOT_A_VALUE
          : rawFrom(variable, texts);
      const parsed = parseVariableValue(variable, raw, rules);
      if (parsed.ok) return [name, parsed.value] as const;
    }
    rejected.push(name);
    return [name, defaultVariableValue(variable)] as const;
  });
  const named = [...query].flatMap(([key, value]) => {
    if (!isVariableParam(key)) return [];
    return [key.startsWith(VARIABLE_PREFIX) ? key.slice(VARIABLE_PREFIX.length) : value];
  });
  return {
    values: Object.fromEntries(values),
    rejected,
    unknown: named.some((name) => !Object.hasOwn(declared, name)),
  };
}

/** Los parámetros de la dirección como los entrega Next (`searchParams`). */
export function queryFrom(
  params: Readonly<Record<string, string | readonly string[] | undefined>>,
): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of typeof value === "string" ? [value] : (value ?? [])) query.append(key, item);
  }
  return query;
}
