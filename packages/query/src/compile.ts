/**
 * Arma la consulta para la fuente. Del texto ya analizado, los parámetros declarados y sus
 * valores revisados, sale el texto final con una marca del dialecto por valor (`$1`, `?`,
 * `@p1`) y la lista de valores, en el orden de sus marcas. El valor nunca se pega en el texto,
 * salvo en una fuente sin parámetros (`inline`): ahí lo escribe `literal`, la función de escape
 * del conector.
 *
 * Si el dialecto dice cómo se llama cada tipo en su fuente (`parameterTypes`), la marca va con
 * el suyo: `CAST($1 AS bigint)`. Así un parámetro es del tipo que se declaró aunque no tenga al
 * lado una columna que se lo dé (`{{a}} < {{b}}`), y nadie escribe la conversión a mano. El
 * texto va siempre con la marca sola, y una lista también: va junto a una columna, que le da
 * tipo (`id in ({{ids}})`).
 *
 * Reglas del armado:
 * - Un bloque opcional entra solo si todos sus parámetros tienen valor. Si no, queda fuera
 *   entero.
 * - Un parámetro sin valor fuera de un bloque va como un nulo de su tipo.
 * - Una lista va como varios valores separados por comas: `in ({{ids}})`. Sin valor, un nulo.
 * - `{{user.groups}}` va como lista; si la persona no tiene grupos, un nulo de texto.
 * - Cada valor, cada `[[`, cada `]]` y cada bloque que no entra quedan separados por un espacio
 *   de lo que tienen al lado. Así nada de lo que el motor pone o quita se pega al texto vecino
 *   y forma otra cosa: dos guiones que abren un comentario, una `E` que cambia cómo se lee el
 *   texto que sigue, dos `$` que abren un texto.
 */
import {
  type JsonValue,
  type ParameterTypeKey,
  parameterTypeKey,
  placeholder,
  type QueryParam,
  type SqlDialect,
} from "@mixto/connectors";
import { AppError, isAppError, type QueryParameter } from "@mixto/core";
import {
  assertQueryContext,
  brokenTextAt,
  type ContextVariable,
  contextValues,
  type QueryContext,
  type TypedValue,
} from "./context";
import {
  assertTypedValue,
  normalizedParameters,
  type ResolvedParameters,
  resolveParameters,
} from "./parameters";
import {
  type ParsedTemplate,
  parseTemplate,
  type Reference,
  type ReferencePart,
  type TemplatePart,
  type TemplateProblem,
  type TextPart,
  templateError,
} from "./template";

/** Cuántos valores puede llevar una consulta armada, contando cada elemento de una lista. */
export const COMPILED_MAX_PARAMS = 10_000;

/** Cuántos valores puede llevar una consulta en esta fuente: los del motor, o menos si admite menos. */
export const maxParamsOf = ({ maxParameters }: Pick<SqlDialect, "maxParameters">): number =>
  Math.min(COMPILED_MAX_PARAMS, maxParameters ?? COMPILED_MAX_PARAMS);

/** Corta antes de que la fuente rechace la consulta: `count` son los valores que ya lleva. */
export function assertParamCount(dialect: SqlDialect, count: number): void {
  const max = maxParamsOf(dialect);
  if (count > max) {
    throw new AppError("validation_failed", "The query has too many values", {
      details: { reason: "too_many_values", max },
    });
  }
}

/** La función de escape de una fuente sin parámetros. */
export type LiteralWriter = (param: QueryParam) => string;

/** Si una consulta no se mandó por llevar más valores de los que caben. */
export const hasTooManyValues = (error: unknown): boolean =>
  isAppError(error) && error.details.reason === "too_many_values";

export interface CompiledQuery {
  /** El texto para la fuente. */
  readonly sql: string;
  /** Los valores, en el orden de sus marcas. Vacío en una fuente `inline`. */
  readonly params: readonly QueryParam[];
}

// ── Revisar el texto contra lo declarado ───────────────────────────────────────────────

function eachReference(parts: readonly TemplatePart[], visit: (part: ReferencePart) => void): void {
  const one = (part: TextPart | ReferencePart) => {
    if (part.kind === "reference") visit(part);
  };
  for (const part of parts) {
    if (part.kind === "block") part.parts.forEach(one);
    else one(part);
  }
}

/**
 * Revisa que cada parámetro que nombra el texto esté declarado y se use como corresponde a su
 * tipo. Un parámetro declarado que el texto no usa no es un error.
 */
export function checkTemplate(
  template: ParsedTemplate,
  declarations: readonly QueryParameter[],
): void {
  const byName = new Map(declarations.map((declaration) => [declaration.name, declaration]));
  const problems: TemplateProblem[] = [];
  eachReference(template.parts, ({ reference, position }) => {
    if (reference.kind !== "parameter") return;
    const declaration = byName.get(reference.name);
    if (declaration === undefined) {
      problems.push({ problem: "unknown_parameter", ...position });
    } else if (declaration.type === "date_range" && reference.part === null) {
      problems.push({ problem: "range_needs_part", ...position });
    } else if (declaration.type !== "date_range" && reference.part !== null) {
      problems.push({ problem: "part_not_allowed", ...position });
    }
  });
  if (problems.length > 0) throw templateError(problems);
}

// ── Valores de cada marca ──────────────────────────────────────────────────────────────

/** El nulo que corresponde a un parámetro sin valor, con el tipo que tendría su valor. */
function nullOf(declaration: QueryParameter): TypedValue {
  switch (declaration.type) {
    case "text":
    case "choice":
      return { type: "text", value: null };
    case "number":
      return { type: declaration.validation.integer ? "integer" : "decimal", value: null };
    case "boolean":
      return { type: "boolean", value: null };
    case "date":
    case "date_range":
      return { type: "date", value: null };
    case "list":
      return { type: declaration.itemType === "number" ? "decimal" : "text", value: null };
  }
}

/** Un parámetro declarado cuya marca va, en esta fuente, con el nombre de su tipo. */
export interface TypedParameter {
  /** El nombre con que se declaró. */
  readonly parameter: string;
  /** Con qué tipo viaja. */
  readonly type: ParameterTypeKey;
}

/**
 * Los parámetros que viajaron a la fuente con su tipo escrito en la marca (`CAST($1 AS bigint)`),
 * en el orden en que aparecen. El texto y las listas no están nunca, ni el parámetro de un bloque
 * opcional que no entró a la consulta; y en una fuente que no declara `parameterTypes`, ninguno.
 *
 * Sirve para decirle a quien escribe la consulta qué declaró, cuando la fuente la rechaza: con
 * el tipo en la marca, un número ya no se compara con una columna de texto, y donde la fuente
 * pide un entero hay que declararlo entero. No trae ningún valor.
 */
export function typedParameters(
  query: { readonly template: ParsedTemplate; readonly values: ResolvedParameters },
  declarations: readonly QueryParameter[],
  dialect: SqlDialect,
): TypedParameter[] {
  const byName = new Map(declarations.map((declaration) => [declaration.name, declaration]));
  const typed = new Map<string, ParameterTypeKey>();
  const note = (part: TextPart | ReferencePart): void => {
    if (part.kind !== "reference" || part.reference.kind !== "parameter") return;
    const declaration = byName.get(part.reference.name);
    // Una lista va sin tipo: no está entre los que viajan con él.
    if (declaration === undefined || declaration.type === "list") return;
    // El tipo con que viaja es el de su nulo: el mismo para cualquier valor.
    const key = parameterTypeKey(nullOf(declaration).type, null);
    if (key !== undefined && dialect.parameterTypes?.[key] !== undefined) {
      typed.set(declaration.name, key);
    }
  };
  for (const part of query.template.parts) {
    if (part.kind !== "block") note(part);
    // Un bloque entra solo si todos sus parámetros tienen valor: si no, nada suyo viajó.
    else if (part.parameters.every((name) => hasValue(query.values, name)))
      part.parts.forEach(note);
  }
  return [...typed].map(([parameter, type]) => ({ parameter, type }));
}

/**
 * La referencia es a una lista. Una lista va siempre sin tipo en la marca, también en una
 * fuente que declara `parameterTypes`, y también su nulo: se usa junto a una columna
 * (`id in ({{ids}})`), que es la que le da tipo. Con tipo, una lista de números viajaría como
 * decimal (la declaración de una lista no tiene "entero"): contra una columna entera la base no
 * usaría su índice, y contra una de texto fallaría (ADR 0066).
 */
function isList(declarations: ReadonlyMap<string, QueryParameter>, reference: Reference): boolean {
  return reference.kind === "parameter" && declarations.get(reference.name)?.type === "list";
}

function hasValue(values: ResolvedParameters, name: string): boolean {
  return (values.get(name) ?? null) !== null;
}

// ── El texto final ─────────────────────────────────────────────────────────────────────

/**
 * Con qué termina un trozo para que lo siguiente no se le pegue, y con qué empieza un trozo
 * para no pegarse a lo anterior: espacios, y los signos que no forman nada con su vecino.
 */
const ENDS_APART = /[ \t\n(,]/;
const STARTS_APART = /[ \t\n,);]/;

/** Escribe el texto final y junta los valores. */
class QueryWriter {
  private sql = "";
  private spaceDue = false;
  private count = 0;
  private readonly params: QueryParam[] = [];

  constructor(
    private readonly dialect: SqlDialect,
    private readonly literal: LiteralWriter | undefined,
    first: number,
  ) {
    this.count = first - 1;
  }

  /** Texto de quien escribió la consulta, tal cual. */
  text(text: string): void {
    if (text === "") return;
    if (this.spaceDue && !STARTS_APART.test(text[0] ?? "")) this.sql += " ";
    this.spaceDue = false;
    this.sql += text;
  }

  /** Un corte: lo que venga después no se pega a lo que hay antes. */
  cut(): void {
    if (this.sql !== "" && !ENDS_APART.test(this.sql.at(-1) ?? "")) this.spaceDue = true;
  }

  /**
   * Uno o más valores, separados por comas, en el lugar de una marca. `typed` dice si la marca
   * lleva el nombre de su tipo, donde el dialecto lo declara. Los de una lista no lo llevan.
   */
  values(values: readonly TypedValue[], typed: boolean): void {
    const pieces = values.map((value) => this.one(value, typed));
    this.cut();
    this.text(pieces.join(", "));
    this.cut();
  }

  private one(value: TypedValue, typed: boolean): string {
    assertTypedValue(value);
    this.count += 1;
    assertParamCount(this.dialect, this.count);
    const param: QueryParam = { name: `p${this.count}`, ...value };
    if (this.dialect.parameters.style !== "inline") {
      this.params.push(param);
      // Con el nombre de su tipo, si el dialecto lo declara: `CAST($1 AS bigint)`.
      return placeholder(this.dialect, this.count, param, { typed });
    }
    if (this.literal === undefined) {
      throw new AppError("internal", "A source without parameters needs its literal function");
    }
    const written = this.literal(param);
    // La función es del conector: lo que devuelva se revisa antes de ponerlo en el texto.
    if (typeof written !== "string" || written === "" || brokenTextAt(written) !== -1) {
      throw new AppError("internal", "The connector wrote a value that cannot go in the query");
    }
    return written;
  }

  result(): CompiledQuery {
    return { sql: this.sql, params: this.params };
  }
}

export interface CompileRequest {
  readonly template: ParsedTemplate;
  readonly declarations: readonly QueryParameter[];
  /** Los valores ya revisados, de `resolveParameters`. */
  readonly values: ResolvedParameters;
  readonly context: QueryContext;
  readonly dialect: SqlDialect;
  /** La función de escape del conector. Solo con un dialecto `inline`, y ahí es obligatoria. */
  readonly literal?: LiteralWriter | undefined;
  /**
   * El número de la primera marca, desde 1. Lo pide quien mete la consulta dentro de otra que ya
   * lleva valores (un modelo une varios datasets en una sentencia, ADR 0237).
   */
  readonly firstParameter?: number | undefined;
}

/** Arma el texto final y sus valores. */
export function compileQuery(request: CompileRequest): CompiledQuery {
  return compileWithApplied(request).compiled;
}

/**
 * Arma el texto final y dice qué parámetros entraron en él. Lo decide el mismo recorrido que
 * escribe el texto: un parámetro que no se nombra, o que va en un bloque que quedó fuera porque
 * otro de sus parámetros no tiene valor, no entra.
 */
function compileWithApplied(request: CompileRequest): {
  compiled: CompiledQuery;
  applied: ReadonlySet<string>;
} {
  const { template, declarations, values, context, dialect, literal } = request;
  const applied = new Set<string>();
  checkTemplate(template, declarations);
  if (template.contextVariables.length > 0) assertQueryContext(context);
  const byName = new Map(declarations.map((declaration) => [declaration.name, declaration]));
  const first = request.firstParameter ?? 1;
  if (!Number.isSafeInteger(first) || first < 1) {
    throw new AppError("internal", "The first parameter number must be a whole number from 1");
  }
  const writer = new QueryWriter(dialect, literal, first);

  const valuesOf = (reference: Reference): TypedValue[] => {
    if (reference.kind === "context") {
      const found = contextValues(reference.variable, context);
      return found.length > 0 ? found : [{ type: "text", value: null }];
    }
    const declaration = byName.get(reference.name);
    if (declaration === undefined) {
      throw new AppError("internal", "A parameter of the query is not declared");
    }
    const value = values.get(reference.name) ?? null;
    if (value === null) return [nullOf(declaration)];
    switch (value.kind) {
      case "scalar":
        return [value.value];
      case "list":
        return [...value.values];
      case "range":
        return [{ type: "date", value: reference.part === "to" ? value.to : value.from }];
    }
  };

  const write = (part: TextPart | ReferencePart) => {
    if (part.kind === "text") {
      writer.text(part.text);
      return;
    }
    if (part.reference.kind === "parameter") applied.add(part.reference.name);
    writer.values(valuesOf(part.reference), !isList(byName, part.reference));
  };

  for (const part of template.parts) {
    if (part.kind !== "block") {
      write(part);
      continue;
    }
    writer.cut();
    if (part.parameters.every((name) => hasValue(values, name))) part.parts.forEach(write);
    writer.cut();
  }
  return { compiled: writer.result(), applied };
}

// ── Todo junto ─────────────────────────────────────────────────────────────────────────

export interface PrepareRequest {
  /** El texto de la consulta, con sus `{{...}}` y `[[...]]`. */
  readonly text: string;
  readonly declarations: readonly QueryParameter[];
  /** Los valores que manda quien pregunta, sin revisar. */
  readonly input: unknown;
  readonly context: QueryContext;
  readonly dialect: SqlDialect;
  readonly literal?: LiteralWriter | undefined;
}

export interface PreparedQuery extends CompiledQuery {
  readonly template: ParsedTemplate;
  readonly values: ResolvedParameters;
  /** Los valores en forma estable, para la llave de caché y la huella del historial. */
  readonly normalized: JsonValue;
  /** Las variables de contexto que usa, con su valor. Entran a la llave de caché. */
  readonly context: JsonValue;
  /**
   * El texto final con cada valor cambiado por un `0`: lo mismo que va a la fuente, sin
   * ningún valor adentro. Es lo que mira el filtro de solo lectura, para que un valor no
   * cambie lo que el filtro ve ni salga en su mensaje.
   */
  readonly skeleton: string;
  /**
   * Los parámetros que entraron al texto final. Uno declarado que la consulta no nombra, o que va
   * en un bloque que quedó fuera, no está: su valor no llega a la fuente (ADR 0162).
   */
  readonly applied: ReadonlySet<string>;
}

/** El valor que ocupa el lugar de cada valor en el esqueleto de una fuente sin parámetros. */
const NEUTRAL_LITERAL: LiteralWriter = () => "0";

/** Los valores de las variables de contexto que usa el texto, en forma estable. */
export function usedContext(template: ParsedTemplate, context: QueryContext): JsonValue {
  const out: Record<string, JsonValue> = {};
  const variables: ContextVariable[] = [...template.contextVariables].sort();
  for (const variable of variables) {
    out[variable] = contextValues(variable, context).map((value) => value.value);
  }
  return out;
}

/**
 * Los pasos del analizador en orden: lee el texto, lo revisa contra lo declarado, revisa los
 * valores y arma la consulta. Cada paso corta con su propio error.
 */
export function prepareQuery(request: PrepareRequest): PreparedQuery {
  const template = parseTemplate(request.text, request.dialect);
  checkTemplate(template, request.declarations);
  const values = resolveParameters(request.declarations, request.input, request.context);
  const compile = {
    template,
    declarations: request.declarations,
    values,
    context: request.context,
  };
  const { compiled, applied } = compileWithApplied({
    ...compile,
    dialect: request.dialect,
    literal: request.literal,
  });
  const skeleton =
    request.dialect.parameters.style === "inline"
      ? compileQuery({ ...compile, dialect: request.dialect, literal: NEUTRAL_LITERAL }).sql
      : compiled.sql;
  return {
    ...compiled,
    template,
    values,
    normalized: normalizedParameters(values),
    context: usedContext(template, request.context),
    skeleton,
    applied,
  };
}
