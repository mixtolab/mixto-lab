/**
 * Some of the rows of a query, chosen by what they say in some of its columns (ADR 0392): asked of
 * the source to be looked at, or written in the query to keep only those.
 */
import {
  columnValueSql,
  comparedSql,
  quoteIdentifier,
  type SqlDialect,
  toCommonValue,
} from "@mixto/connectors";
import { type AccessDecision, isAppError } from "@mixto/core";
import type { CompiledQuery } from "./compile";
import { dateLiteral, datetimeLiteral } from "./model/time";
import {
  asSubquery,
  cannotShapeInSource,
  type PushdownQuery,
  rowsThatMeet,
  type SourceCondition,
  type SourceValue,
  withoutSeparator,
} from "./pushdown";
import { shapeError } from "./shape";
import { sourceValueOf } from "./source-shape";
import { dialectProfile, lex, parseTemplate } from "./template";

/** What a column has to say for its row to be looked at. */
export type RowLook =
  /** From one of its values, up to another one that is no longer in. */
  | {
      readonly kind: "stretch";
      readonly column: string;
      readonly type: "integer" | "decimal" | "float" | "date" | "datetime" | "time";
      readonly from: string | number;
      /** `null`: from there on, whatever there is. */
      readonly to: string | number | null;
    }
  | {
      readonly kind: "values";
      readonly column: string;
      readonly type: "text" | "boolean";
      /** As they are written: those of a yes or no, `true` and `false`. */
      readonly values: readonly string[];
    };

/** A value in the form its type has. It was written by whoever asks: it may have none. */
function typedValue({ type, column }: RowLook, value: string | number): SourceValue {
  try {
    const typed =
      type === "datetime"
        ? { type, value: toCommonValue(type, value) }
        : sourceValueOf({ name: column, type }, type === "boolean" ? value === "true" : value);
    if (typed !== null && typed.value !== null && !Number.isNaN(typed.value)) return typed;
  } catch (error) {
    if (!isAppError(error)) throw error;
  }
  throw shapeError("invalid_value", { field: column });
}

const conditionOf = (look: RowLook): SourceCondition => {
  const column = { name: look.column, type: look.type };
  const sourceValue = (value: string | number) => typedValue(look, value);
  if (look.kind === "values") {
    return { kind: "in", column, values: look.values.map(sourceValue) };
  }
  const from = {
    kind: "compare",
    column,
    op: ">=",
    to: sourceValue(look.from),
  } as const;
  if (look.to === null) return from;
  const to = { kind: "compare", column, op: "<", to: sourceValue(look.to) } as const;
  return { kind: "all", of: [from, to] };
};

/** Whether a source can be asked for some of the rows of a query, and give the same ones. */
export const findsRows = (dialect: SqlDialect): boolean =>
  dialect.grouping !== undefined && dialect.parameters.style !== "inline";

/**
 * The same query with only the rows that are looked at: its columns are still the ones it has. It
 * does not decide what whoever asks can see: the access gate goes over what it brings, as over any
 * other run. What it does refuse is to choose rows by a column that reaches them empty.
 */
export function lookedRows(
  query: CompiledQuery,
  dialect: SqlDialect,
  access: AccessDecision | null,
  looks: readonly RowLook[],
): CompiledQuery {
  if (!findsRows(dialect)) {
    throw cannotShapeInSource("filter_not_in_source");
  }
  return rowsThatMeet(query, dialect, access, looks.map(conditionOf));
}

/** How many they are, for when there are more of them than what is brought. */
export const lookedCount = (looks: readonly RowLook[]): PushdownQuery => ({
  filters: looks.map(conditionOf),
  select: { kind: "groups", keys: [], measures: [{ agg: "count_rows", column: null }] },
  keepOrder: false,
});

// ── Written in the query ───────────────────────────────────────────────────────────────

/** A text between quotes, as this source reads it. */
function quotedText(dialect: SqlDialect, value: string): string {
  const inside =
    dialect.stringEscape === "backslash"
      ? value
          .replaceAll("\\", "\\\\")
          .replaceAll("'", "\\'")
          .replaceAll("\n", "\\n")
          .replaceAll("\r", "\\r")
      : value.replaceAll("'", "''");
  return `${dialect.writtenText?.prefix ?? ""}'${inside}'`;
}

function literal(dialect: SqlDialect, type: RowLook["type"], value: string | number): string {
  const text = String(value);
  const named = (key: "date" | "datetime" | "instant" | "time" | "boolean") =>
    dialect.parameterTypes?.[key];
  switch (type) {
    case "text":
      return quotedText(dialect, text);
    case "boolean": {
      const written = named("boolean");
      const yes = text === "true";
      // Where there is a type of yes and no, its two values have a name. Where it is kept in
      // another one, a 1 is a yes.
      if (written === undefined || /^bool/i.test(written)) return yes ? "true" : "false";
      return `cast('${yes ? 1 : 0}' as ${written})`;
    }
    case "integer":
    case "decimal":
    case "float":
      return String(toCommonValue("decimal", value));
    // Where the types are not declared, the source gives a text the type of what it is compared with.
    case "date":
      return named("date") === undefined ? quotedText(dialect, text) : dateLiteral(dialect, text);
    case "datetime": {
      const key = text.endsWith("Z") ? "instant" : "datetime";
      return named(key) === undefined ? quotedText(dialect, text) : datetimeLiteral(dialect, text);
    }
    case "time": {
      const written = named("time");
      const quoted = quotedText(dialect, String(toCommonValue("time", text)));
      return written === undefined ? quoted : `cast(${quoted} as ${written})`;
    }
  }
}

/** The condition as a person would write it, as long as it keeps the same rows. */
function writtenLook(dialect: SqlDialect, look: RowLook): string {
  // What does not have the form of its type is refused here too, and not written.
  conditionOf(look);
  const plain = quoteIdentifier(dialect, look.column);
  const exact = (value: string) =>
    dialect.grouping === undefined
      ? value
      : comparedSql(dialect, look.type, columnValueSql(dialect, look.type, value));
  if (look.kind === "values") {
    const asWritten = look.type !== "text" || dialect.writtenText?.exact === true;
    const column = asWritten ? plain : exact(plain);
    const values = look.values.map((one) => {
      const written = literal(dialect, look.type, one);
      return asWritten ? written : comparedSql(dialect, look.type, written);
    });
    const [only, ...more] = values;
    return more.length === 0 ? `${column} = ${only}` : `${column} in (${values.join(", ")})`;
  }
  const from = literal(dialect, look.type, look.from);
  // With nothing after, something that is not a number or not a date goes past any other one.
  if (look.to === null) return `${exact(plain)} >= ${from}`;
  return `${plain} >= ${from} and ${plain} < ${literal(dialect, look.type, look.to)}`;
}

/** What changes which rows a query brings, or in which order, after its `from`. */
const CLAUSES =
  /\b(?:or|group|having|order|limit|offset|fetch|union|intersect|except|minus|window|qualify|for|option|into|connect|start|with)\b/;

/**
 * Where a condition can be written at the end of the query as it is: it brings one whole table, with
 * or without conditions of its own. `null` if it does something else.
 */
function openEnd(text: string, dialect: SqlDialect): "where" | "and" | null {
  // A value or a piece that may not go in changes what the query is when it runs.
  if (text.includes("{{") || text.includes("[[")) return null;
  const { hidden } = lex(text, dialect, dialectProfile(dialect));
  let code = "";
  let copied = 0;
  for (let at = 0; at + 1 < hidden.length; at += 2) {
    const [start = 0, end = 0] = [hidden[at], hidden[at + 1]];
    const opening = text.slice(start, start + 2);
    const comment = opening === "--" || opening === "/*" || opening.startsWith("#");
    code += text.slice(copied, start) + (comment ? " " : "q");
    copied = end;
  }
  code = `${code}${text.slice(copied)}`.toLowerCase().trim();
  const name = "[\\p{L}\\p{N}_$#-]+";
  const whole = new RegExp(
    `^select\\s+\\*\\s+from\\s+${name}(?:\\.${name})*(?:\\s+where\\s(.*))?$`,
    "su",
  );
  const found = whole.exec(code);
  if (found === null) return null;
  const own = found[1];
  if (own === undefined) return "where";
  return CLAUSES.test(own) ? null : "and";
}

/**
 * The query, written to bring only those rows. The condition goes at its end if the query is a whole
 * table; if not, it goes around it, which leaves the same rows whatever it does inside. `null` if it
 * cannot be written so that it says the same: then it is for a person to write.
 */
export function keepLooked(
  text: string,
  dialect: SqlDialect,
  looks: readonly RowLook[],
): string | null {
  if (looks.length === 0) return text;
  const conditions = looks.map((look) => writtenLook(dialect, look)).join("\n  and ");
  const own = withoutSeparator(text, dialect).trimEnd();
  const end = openEnd(own, dialect);
  let kept: string;
  if (end !== null) {
    kept = `${own}\n${end === "where" ? "where" : "  and"} ${conditions}`;
  } else {
    if (dialect.grouping === undefined) return null;
    const { head, body, tail } = asSubquery(own, dialect, true);
    kept = `${head}select d.*\nfrom (\n${body}\n) as d\nwhere ${conditions}${tail}`;
  }
  // A value may say something that in a query is not a text: `{{name}}` is a parameter.
  try {
    parseTemplate(kept, dialect);
    return kept;
  } catch (error) {
    if (isAppError(error)) return null;
    throw error;
  }
}
