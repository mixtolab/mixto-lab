/**
 * Un conector de mentira de la familia `sql` cuya fuente no tiene parámetros: los valores van
 * escritos en el texto de la consulta, con `literal`, la función de escape del conector. Su
 * fuente lee la barra invertida como escape, dentro de un valor entre comillas simples y dentro
 * de un nombre entre comillas invertidas, como hacen algunas fuentes reales. Por eso es el
 * banco de prueba de `literal` y de `identifierEscape: "backslash"`.
 *
 * Entiende las pocas formas de consulta que arma la suite de conformidad:
 *
 *   select * from `tienda`.`pedidos` [where `cliente` = 'Ana'] [limit 10]
 *   select * from `tienda`.`pedidos` where 9 < 10
 *
 * Los valores pueden ser texto entre comillas simples, números, `true`, `false` o `null`. Dos
 * valores sin columna al lado se comparan cada uno con su tipo: dos números, como números.
 */
import { AppError, isAppError } from "@mixto/core";
import { type CallOptions, defineConnector, type QueryParam } from "../connector";
import { SourceError } from "../errors";
import type { ConnectorManifest } from "../manifest";
import { toCommonValue } from "../values";
import type { MemorySource, MemoryTable } from "./memory-source";
import {
  MEMORY_CONNECTION_FIELDS,
  memoryCursor,
  reachMemorySource,
  testMemorySource,
} from "./memory-sql-connector";

export const MEMORY_INLINE_MANIFEST = {
  contract: 3,
  id: "memory-inline",
  version: "1.0.0",
  name: { en: "In-memory source without parameters", es: "Fuente en memoria sin parámetros" },
  family: "sql",
  settingsVersion: 1,
  config: { fields: MEMORY_CONNECTION_FIELDS },
  dialect: {
    name: "memory-inline",
    identifierQuote: "backtick",
    identifierEscape: "backslash",
    stringEscape: "backslash",
    statementSeparator: "semicolon",
    parameters: { style: "inline" },
    rowLimit: "limit",
  },
  capabilities: ["catalog", "cancel"],
  requirements: ["outbound_network"],
} as const satisfies ConnectorManifest;

// ── Escribir un valor ─────────────────────────────────────────────────────────────────

const DIGITS = /^-?\d+$/;
const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** Texto entre comillas simples: la barra invertida y la comilla van con su barra delante. */
export function memoryInlineQuote(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

/** La función de escape de esta fuente. Un valor que no tiene la forma de su tipo no se escribe. */
export function memoryInlineLiteral(param: QueryParam): string {
  const { value } = param;
  if (value === null) return "null";
  const invalid = () => new AppError("internal", `A ${param.type} parameter has an invalid value`);
  switch (param.type) {
    case "integer":
      if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
      if (typeof value === "string" && DIGITS.test(value)) return value;
      throw invalid();
    case "decimal":
      if (typeof value === "string" && PLAIN_DECIMAL.test(value)) return value;
      throw invalid();
    case "float":
      if (typeof value === "number" && Number.isFinite(value)) return String(value);
      throw invalid();
    case "boolean":
      return value === true ? "true" : "false";
    default:
      if (typeof value !== "string") throw invalid();
      return memoryInlineQuote(value);
  }
}

// ── Leer la consulta ──────────────────────────────────────────────────────────────────

type Literal =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "number"; readonly value: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "null" };

/** Lo que va después de `where`: una columna igual a un valor, o dos valores comparados. */
type Where =
  | { readonly kind: "column"; readonly column: string; readonly value: Literal }
  | {
      readonly kind: "values";
      readonly left: Literal;
      readonly operator: "=" | "<";
      readonly right: Literal;
    };

interface Parsed {
  readonly path: string[];
  readonly where?: Where;
  readonly limit?: number;
}

function syntax(sourceMessage: string): SourceError {
  return new SourceError("syntax", "The source could not understand the query", { sourceMessage });
}

/** Un lector de la consulta, carácter por carácter, como el de una fuente de verdad. */
class Reader {
  private at = 0;
  constructor(private readonly text: string) {}

  private skipSpaces(): void {
    while (this.at < this.text.length && /\s/.test(this.text[this.at] ?? "")) this.at += 1;
  }

  done(): boolean {
    this.skipSpaces();
    if (this.text[this.at] === ";") this.at += 1;
    this.skipSpaces();
    return this.at >= this.text.length;
  }

  word(expected: string): boolean {
    this.skipSpaces();
    const next = this.text.slice(this.at, this.at + expected.length);
    const after = this.text[this.at + expected.length] ?? " ";
    if (next.toLowerCase() !== expected || /[A-Za-z0-9_]/.test(after)) return false;
    this.at += expected.length;
    return true;
  }

  symbol(expected: string): boolean {
    this.skipSpaces();
    if (!this.text.startsWith(expected, this.at)) return false;
    this.at += expected.length;
    return true;
  }

  /** Un nombre: entre comillas invertidas, con barra invertida como escape, o sin comillas. */
  name(): string {
    this.skipSpaces();
    if (this.text[this.at] === "`") {
      this.at += 1;
      let out = "";
      while (this.at < this.text.length) {
        const char = this.text[this.at] ?? "";
        if (char === "\\") {
          out += this.text[this.at + 1] ?? "";
          this.at += 2;
        } else if (char === "`") {
          this.at += 1;
          if (out === "") throw syntax("empty quoted name");
          return out;
        } else {
          out += char;
          this.at += 1;
        }
      }
      throw syntax("unterminated quoted name");
    }
    const bare = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.text.slice(this.at));
    if (!bare) throw syntax(`expected a name at position ${this.at}`);
    this.at += bare[0].length;
    return bare[0];
  }

  /** Un valor: texto entre comillas simples (con barra invertida como escape), número o palabra. */
  literal(): Literal {
    this.skipSpaces();
    if (this.text[this.at] === "'") {
      this.at += 1;
      let out = "";
      while (this.at < this.text.length) {
        const char = this.text[this.at] ?? "";
        if (char === "\\") {
          out += this.text[this.at + 1] ?? "";
          this.at += 2;
        } else if (char === "'" && this.text[this.at + 1] === "'") {
          out += "'";
          this.at += 2;
        } else if (char === "'") {
          this.at += 1;
          return { kind: "text", value: out };
        } else {
          out += char;
          this.at += 1;
        }
      }
      throw syntax("unterminated string");
    }
    const number = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/.exec(this.text.slice(this.at));
    if (number) {
      this.at += number[0].length;
      return { kind: "number", value: number[0] };
    }
    if (this.word("true")) return { kind: "boolean", value: true };
    if (this.word("false")) return { kind: "boolean", value: false };
    if (this.word("null")) return { kind: "null" };
    throw syntax(`expected a value at position ${this.at}`);
  }

  /** Dice si lo que sigue es un nombre, sin leerlo: lo demás es un valor. */
  nameAhead(): boolean {
    this.skipSpaces();
    const rest = this.text.slice(this.at);
    if (rest.startsWith("`")) return true;
    return /^[A-Za-z_]/.test(rest) && !/^(?:true|false|null)(?![A-Za-z0-9_])/i.test(rest);
  }

  integer(): number {
    this.skipSpaces();
    const digits = /^\d{1,9}/.exec(this.text.slice(this.at));
    if (!digits) throw syntax("expected a number of rows");
    this.at += digits[0].length;
    return Number(digits[0]);
  }
}

function parse(sql: string): Parsed {
  const reader = new Reader(sql);
  if (!reader.word("select") || !reader.symbol("*") || !reader.word("from")) {
    throw syntax("expected select * from <table>");
  }
  const path = [reader.name()];
  while (reader.symbol(".")) path.push(reader.name());
  let where: Where | undefined;
  if (reader.word("where")) {
    if (reader.nameAhead()) {
      const column = reader.name();
      if (!reader.symbol("=")) throw syntax("expected =");
      where = { kind: "column", column, value: reader.literal() };
    } else {
      const left = reader.literal();
      const operator = reader.symbol("=") ? "=" : reader.symbol("<") ? "<" : undefined;
      if (operator === undefined) throw syntax("expected = or <");
      where = { kind: "values", left, operator, right: reader.literal() };
    }
  }
  const limit = reader.word("limit") ? reader.integer() : undefined;
  if (!reader.done()) throw syntax("unexpected text after the query");
  return { path, ...(where ? { where } : {}), ...(limit === undefined ? {} : { limit }) };
}

/** El valor escrito, en la forma del tipo de su columna. Si no se puede, es un error de sintaxis. */
function valueFor(table: MemoryTable, index: number, literal: Literal): unknown {
  const column = table.columns[index];
  if (!column || literal.kind === "null") return null;
  try {
    if (literal.kind === "boolean") return toCommonValue(column.type, literal.value);
    if (literal.kind === "number" && column.type === "float") {
      return toCommonValue(column.type, Number(literal.value));
    }
    return toCommonValue(column.type, literal.value);
  } catch (error) {
    if (!isAppError(error)) throw error;
    throw new SourceError("syntax", "A value does not match the type of its column", {
      sourceMessage: `invalid value for column of type ${column.type}`,
    });
  }
}

/** Compara dos valores escritos, cada uno con su tipo. Nada es igual ni menor que un nulo. */
function holds(left: Literal, operator: "=" | "<", right: Literal): boolean {
  if (left.kind === "null" || right.kind === "null") return false;
  if (left.kind !== right.kind) {
    throw new SourceError("syntax", "The query compares values of different types", {
      sourceMessage: `cannot compare a ${left.kind} with a ${right.kind}`,
    });
  }
  const a = left.kind === "number" ? Number(left.value) : left.value;
  const b = right.kind === "number" ? Number(right.value) : right.value;
  return operator === "=" ? a === b : a < b;
}

function rowsOf(source: MemorySource, parsed: Parsed) {
  const table = source.table(parsed.path);
  if (!table) {
    throw new SourceError("syntax", "The query names a table that does not exist", {
      sourceMessage: `table ${parsed.path.join(".")} does not exist`,
    });
  }
  if (!parsed.where) return { table, rows: table.rows };
  if (parsed.where.kind === "values") {
    const { left, operator, right } = parsed.where;
    return { table, rows: holds(left, operator, right) ? table.rows : [] };
  }
  const { column: name, value } = parsed.where;
  const index = table.columns.findIndex((column) => column.name === name);
  const column = table.columns[index];
  if (!column) {
    throw new SourceError("syntax", "The query names a column that does not exist", {
      sourceMessage: `unknown column ${name}`,
    });
  }
  const wanted = valueFor(table, index, value);
  if (wanted === null) return { table, rows: [] };
  const key = JSON.stringify(wanted);
  return {
    table,
    rows: table.rows.filter(
      (row) => JSON.stringify(toCommonValue(column.type, row[index])) === key,
    ),
  };
}

// ── El conector ───────────────────────────────────────────────────────────────────────

export function createMemoryInlineConnector(sources: readonly MemorySource[]) {
  return defineConnector({
    manifest: MEMORY_INLINE_MANIFEST,
    literal: memoryInlineLiteral,

    test: (config, context) => testMemorySource(sources, config, context),

    async open(config, context) {
      const { source, account } = await reachMemorySource(sources, config, context);
      source.activity.openSessions += 1;
      let open = true;
      const assertReady = () => {
        if (!open) throw new AppError("internal", "The session is closed");
        if (!account.canRead) {
          throw new SourceError("permission", "The credential is not allowed to read");
        }
      };
      return {
        async introspect(request) {
          assertReady();
          const all = source.options.tables;
          return {
            resources: all.slice(0, request.maxResources).map((table) => ({
              path: table.path,
              kind: table.kind ?? "table",
              columns: table.columns,
            })),
            truncated: all.length > request.maxResources,
          };
        },

        async execute(request, call: CallOptions) {
          assertReady();
          if (request.params.length > 0) {
            throw new AppError("internal", "This source takes no parameters: values go inline");
          }
          const parsed = parse(request.sql);
          const { table, rows } = rowsOf(source, parsed);
          source.activity.queries += 1;
          const maxRows = Math.min(
            request.limits.maxRows,
            parsed.limit ?? Number.POSITIVE_INFINITY,
          );
          return memoryCursor(source, table, rows, { ...request.limits, maxRows }, call);
        },

        async close() {
          if (!open) return;
          open = false;
          source.activity.openSessions -= 1;
        },
      };
    },
  });
}
