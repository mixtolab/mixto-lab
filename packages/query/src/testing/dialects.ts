/**
 * Test dialects, one for each way of receiving the values. Only for tests.
 */
import type { SqlDialect } from "@mixto/connectors";

export const NUMBERED: SqlDialect = {
  name: "numerada",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "numbered", prefix: "$" },
  rowLimit: "limit",
};
export const POSITIONAL: SqlDialect = {
  name: "posicional",
  identifierQuote: "backtick",
  identifierEscape: "backslash",
  stringEscape: "backslash",
  statementSeparator: "semicolon",
  parameters: { style: "positional" },
  rowLimit: "limit",
};
export const NAMED: SqlDialect = {
  name: "con-nombre",
  identifierQuote: "bracket",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "named", prefix: "@" },
  rowLimit: "top",
};
/**
 * A source that repeats the quote in names and reads the backslash in texts: the escaping of texts
 * is not that of names.
 */
export const TEXT_BACKSLASH: SqlDialect = {
  name: "textos-con-barra",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "backslash",
  statementSeparator: "semicolon",
  parameters: { style: "numbered", prefix: "$" },
  rowLimit: "limit",
};
/** The other way round: backslash in names, repeated quote in texts. */
export const NAME_BACKSLASH: SqlDialect = {
  name: "nombres-con-barra",
  identifierQuote: "backtick",
  identifierEscape: "backslash",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "positional" },
  rowLimit: "limit",
};
/** A source where two statements are separated without a semicolon. */
export const NO_SEMICOLON: SqlDialect = {
  name: "sin-punto-y-coma",
  identifierQuote: "bracket",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "optional",
  parameters: { style: "named", prefix: "@" },
  rowLimit: "top",
};
/** A source that receives the values as text: it declares what each type is called. */
export const TYPED: SqlDialect = {
  name: "con-tipos",
  identifierQuote: "double_quote",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "numbered", prefix: "$" },
  parameterTypes: {
    integer: "bigint",
    decimal: "numeric",
    float: "double precision",
    boolean: "boolean",
    date: "date",
    datetime: "timestamp",
    instant: "timestamptz",
    time: "time",
  },
  rowLimit: "limit",
};
export const INLINE: SqlDialect = {
  name: "en-linea",
  identifierQuote: "backtick",
  identifierEscape: "backslash",
  stringEscape: "backslash",
  statementSeparator: "semicolon",
  parameters: { style: "inline" },
  rowLimit: "limit",
};
