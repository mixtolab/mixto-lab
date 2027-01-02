/**
 * Builds the query for the source. From the already analyzed text, the declared parameters and
 * their checked values, comes the final text with a dialect placeholder per value (`$1`, `?`,
 * `@p1`) and the list of values, in the order of their placeholders. The value is never pasted into
 * the text, except in a source without parameters (`inline`): there it is written by `literal`, the
 * connector's escape function.
 *
 * If the dialect says how each type is called in its source (`parameterTypes`), the placeholder
 * goes with its own: `CAST($1 AS bigint)`. That way a parameter is of the type that was declared
 * even if it has no column next to it to give it one (`{{a}} < {{b}}`), and no one writes the
 * conversion by hand. The text always goes with the bare placeholder, and a list too: it goes next
 * to a column, which gives it a type (`id in ({{ids}})`).
 *
 * Building rules:
 * - An optional block goes in only if all its parameters have a value. If not, it is left out
 *   whole.
 * - A parameter without a value outside a block goes as a null of its type.
 * - A list goes as several values separated by commas: `in ({{ids}})`. Without a value, a null.
 * - `{{user.groups}}` goes as a list; if the person has no groups, a text null.
 * - Each value, each `[[`, each `]]` and each block that does not go in is separated by a space
 *   from what it has next to it. That way nothing the engine puts in or takes out sticks to the
 *   neighboring text and forms something else: two hyphens that open a comment, an `E` that changes
 *   how the following text is read, two `$` that open a text.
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

/** How many values a built query can carry, counting each element of a list. */
export const COMPILED_MAX_PARAMS = 10_000;

/**
 * How many values a query can carry in this source: those of the engine, or fewer if it admits fewer.
 */
export const maxParamsOf = ({ maxParameters }: Pick<SqlDialect, "maxParameters">): number =>
  Math.min(COMPILED_MAX_PARAMS, maxParameters ?? COMPILED_MAX_PARAMS);

/** Cuts before the source rejects the query: `count` is the values it already carries. */
export function assertParamCount(dialect: SqlDialect, count: number): void {
  const max = maxParamsOf(dialect);
  if (count > max) {
    throw new AppError("validation_failed", "The query has too many values", {
      details: { reason: "too_many_values", max },
    });
  }
}

/** The escape function of a source without parameters. */
export type LiteralWriter = (param: QueryParam) => string;

/** Whether a query was not sent for carrying more values than fit. */
export const hasTooManyValues = (error: unknown): boolean =>
  isAppError(error) && error.details.reason === "too_many_values";

export interface CompiledQuery {
  /** The text for the source. */
  readonly sql: string;
  /** The values, in the order of their placeholders. Empty in an `inline` source. */
  readonly params: readonly QueryParam[];
  /** It groups: its first row is only known after reading everything (`ExecuteRequest.whole`). */
  readonly whole?: boolean;
  /**
   * The columns it already delivers as the connector would, because the engine wrote them over values it had read:
   * those of a formula. Whoever reads them names them as they are. Reading one again gives the same, and a source
   * that copies the expression in each place that names it works the formula out once more in each.
   */
  readonly clean?: ReadonlySet<string> | undefined;
}

// ── Checking the text against what is declared ───────────────────────────────────────────────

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
 * Checks that each parameter the text names is declared and used as corresponds to its type. A
 * declared parameter the text does not use is not an error.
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

// ── Values of each placeholder ──────────────────────────────────────────────────────────────

/** The null that corresponds to a parameter without a value, with the type its value would have. */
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

/** A declared parameter whose placeholder goes, in this source, with the name of its type. */
export interface TypedParameter {
  /** The name it was declared with. */
  readonly parameter: string;
  /** Which type it travels with. */
  readonly type: ParameterTypeKey;
}

/**
 * The parameters that travelled to the source with their type written in the placeholder
 * (`CAST($1 AS bigint)`), in the order they appear. Text and lists are never there, nor the
 * parameter of an optional block that did not go into the query; and in a source that does not
 * declare `parameterTypes`, none.
 *
 * It serves to tell whoever writes the query what they declared, when the source rejects it: with
 * the type in the placeholder, a number is no longer compared with a text column, and where the
 * source asks for an integer it has to be declared as an integer. It brings no value.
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
    // A list goes without type: it is not among those that travel with it.
    if (declaration === undefined || declaration.type === "list") return;
    // The type it travels with is that of its null: the same for any value.
    const key = parameterTypeKey(nullOf(declaration).type, null);
    if (key !== undefined && dialect.parameterTypes?.[key] !== undefined) {
      typed.set(declaration.name, key);
    }
  };
  for (const part of query.template.parts) {
    if (part.kind !== "block") note(part);
    // A block goes in only if all its parameters have a value: if not, nothing of it travelled.
    else if (part.parameters.every((name) => hasValue(query.values, name)))
      part.parts.forEach(note);
  }
  return [...typed].map(([parameter, type]) => ({ parameter, type }));
}

/**
 * The reference is to a list. A list always goes without type in the placeholder, also in a source
 * that declares `parameterTypes`, and also its null: it is used next to a column
 * (`id in ({{ids}})`), which is what gives it a type. With a type, a list of numbers would travel
 * as decimal (the declaration of a list has no "integer"): against an integer column the database
 * would not use its index, and against a text one it would fail (ADR 0066).
 */
function isList(declarations: ReadonlyMap<string, QueryParameter>, reference: Reference): boolean {
  return reference.kind === "parameter" && declarations.get(reference.name)?.type === "list";
}

function hasValue(values: ResolvedParameters, name: string): boolean {
  return (values.get(name) ?? null) !== null;
}

// ── The final text ─────────────────────────────────────────────────────────────────────

/**
 * What a piece ends with so that what follows does not stick to it, and what a piece starts with so
 * as not to stick to what precedes: spaces, and the signs that form nothing with their neighbor.
 */
const ENDS_APART = /[ \t\n(,]/;
const STARTS_APART = /[ \t\n,);]/;

/** Writes the final text and gathers the values. */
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

  /** Text of whoever wrote the query, as is. */
  text(text: string): void {
    if (text === "") return;
    if (this.spaceDue && !STARTS_APART.test(text[0] ?? "")) this.sql += " ";
    this.spaceDue = false;
    this.sql += text;
  }

  /** A cut: what comes after does not stick to what is before. */
  cut(): void {
    if (this.sql !== "" && !ENDS_APART.test(this.sql.at(-1) ?? "")) this.spaceDue = true;
  }

  /**
   * One or more values, separated by commas, in the place of a placeholder. `typed` says whether
   * the placeholder carries the name of its type, where the dialect declares it. Those of a list do
   * not carry it.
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
      // With the name of its type, if the dialect declares it: `CAST($1 AS bigint)`.
      return placeholder(this.dialect, this.count, param, { typed });
    }
    if (this.literal === undefined) {
      throw new AppError("internal", "A source without parameters needs its literal function");
    }
    const written = this.literal(param);
    // The function is the connector's: what it returns is checked before putting it in the text.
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
  /** The already checked values, from `resolveParameters`. */
  readonly values: ResolvedParameters;
  readonly context: QueryContext;
  readonly dialect: SqlDialect;
  /** The connector's escape function. Only with an `inline` dialect, and there it is mandatory. */
  readonly literal?: LiteralWriter | undefined;
  /**
   * The number of the first placeholder, from 1. It is asked for by whoever puts the query inside
   * another that already carries values (a model joins several datasets in one statement, ADR
   * 0237).
   */
  readonly firstParameter?: number | undefined;
}

/** Builds the final text and its values. */
export function compileQuery(request: CompileRequest): CompiledQuery {
  return compileWithApplied(request).compiled;
}

/**
 * Builds the final text and says which parameters went into it. The same walk that writes the text
 * decides it: a parameter that is not named, or that goes in a block that was left out because
 * another of its parameters has no value, does not go in.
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

// ── All together ─────────────────────────────────────────────────────────────────────────

export interface PrepareRequest {
  /** The query text, with its `{{...}}` and `[[...]]`. */
  readonly text: string;
  readonly declarations: readonly QueryParameter[];
  /** The values sent by whoever asks, unchecked. */
  readonly input: unknown;
  readonly context: QueryContext;
  readonly dialect: SqlDialect;
  readonly literal?: LiteralWriter | undefined;
}

export interface PreparedQuery extends CompiledQuery {
  readonly template: ParsedTemplate;
  readonly values: ResolvedParameters;
  /** The values in stable form, for the cache key and the history fingerprint. */
  readonly normalized: JsonValue;
  /** The context variables it uses, with their value. They go into the cache key. */
  readonly context: JsonValue;
  /**
   * The final text with each value changed for a `0`: the same that goes to the source, without any
   * value inside. It is what the read-only filter looks at, so that a value does not change what
   * the filter sees or come out in its message.
   */
  readonly skeleton: string;
  /**
   * The parameters that went into the final text. A declared one the query does not name, or that
   * goes in a block that was left out, is not there: its value does not reach the source (ADR
   * 0162).
   */
  readonly applied: ReadonlySet<string>;
}

/** The value that takes the place of each value in the skeleton of a source without parameters. */
const NEUTRAL_LITERAL: LiteralWriter = () => "0";

/** The values of the context variables the text uses, in stable form. */
export function usedContext(template: ParsedTemplate, context: QueryContext): JsonValue {
  const out: Record<string, JsonValue> = {};
  const variables: ContextVariable[] = [...template.contextVariables].sort();
  for (const variable of variables) {
    out[variable] = contextValues(variable, context).map((value) => value.value);
  }
  return out;
}

/**
 * The steps of the analyzer in order: it reads the text, checks it against what is declared, checks
 * the values and builds the query. Each step cuts with its own error.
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
