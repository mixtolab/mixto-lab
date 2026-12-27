/**
 * Dialectos de prueba, uno por cada forma de recibir los valores. Solo para pruebas.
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
 * Una fuente que repite la comilla en los nombres y lee la barra invertida en los textos: el
 * escape de los textos no es el de los nombres.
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
/** Al revés: barra invertida en los nombres, comilla repetida en los textos. */
export const NAME_BACKSLASH: SqlDialect = {
  name: "nombres-con-barra",
  identifierQuote: "backtick",
  identifierEscape: "backslash",
  stringEscape: "doubled",
  statementSeparator: "semicolon",
  parameters: { style: "positional" },
  rowLimit: "limit",
};
/** Una fuente donde dos sentencias se separan sin punto y coma. */
export const NO_SEMICOLON: SqlDialect = {
  name: "sin-punto-y-coma",
  identifierQuote: "bracket",
  identifierEscape: "doubled",
  stringEscape: "doubled",
  statementSeparator: "optional",
  parameters: { style: "named", prefix: "@" },
  rowLimit: "top",
};
/** Una fuente que recibe los valores como texto: declara cómo se llama cada tipo. */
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
