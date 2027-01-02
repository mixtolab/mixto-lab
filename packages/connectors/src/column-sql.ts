import { AppError } from "@mixto/core";
import type { SqlDialect } from "./manifest";
import type { CommonType } from "./values";

/** The limits of what a value can be: outside them the connector delivers null. */
const DATE_BOUNDS = {
  date: ["date", "0001-01-01", "9999-12-31"],
  datetime: ["timestamp", "0001-01-01 00:00:00", "9999-12-31 23:59:59.999999"],
} as const;

/** The first and last date the connector delivers, written for the source. */
export function dateBoundsSql(
  dialect: SqlDialect,
  type: "date" | "datetime",
): { readonly first: string; readonly last: string } {
  const [standard, from, to] = DATE_BOUNDS[type];
  const named = dialect.parameterTypes?.[type] ?? standard;
  return { first: `CAST('${from}' AS ${named})`, last: `CAST('${to}' AS ${named})` };
}

/**
 * A value written in such a way that the source compares it letter by letter or byte by byte
 * (`distinctText`, `distinctBinary`). `written` is the already read column (`columnValueSql`) or a
 * parameter placeholder. That of other types, and where the source does not merge different values, stays
 * the same.
 */
export function comparedSql(dialect: SqlDialect, type: CommonType, written: string): string {
  const { distinctText, distinctBinary } = dialect.grouping ?? {};
  const template = type === "text" ? distinctText : type === "binary" ? distinctBinary : undefined;
  return template === undefined ? written : template.replaceAll("{x}", () => written);
}

/**
 * The value of a column written in the source as the connector would deliver it (ADR 0226): a
 * `NaN`, an infinity, a JSON `null` or a date outside years 0001 to 9999 is null, and text is
 * compared letter by letter. `quoted` is the already quoted name. It asks for a dialect with
 * `grouping`.
 */
export function columnValueSql(dialect: SqlDialect, type: CommonType, quoted: string): string {
  const template = dialect.grouping?.exactText;
  if (template === undefined) {
    throw new AppError("internal", "The dialect does not say how to compare text exactly");
  }
  const exactText = () => template.replaceAll("{x}", () => quoted);
  if (dialect.grouping?.plainValues === true && type !== "text" && type !== "json") return quoted;
  switch (type) {
    case "text":
      return exactText();
    case "json": {
      // Without the JSON spaces, which the `json` type keeps as they were written. With `replace`
      // because not all sources read a `trim` of several characters the same way.
      const bare = [" ", "\t", "\n", "\r"].reduce(
        (text, blank) => `REPLACE(${text}, '${blank}', '')`,
        exactText(),
      );
      return `CASE WHEN ${bare} = 'null' THEN NULL ELSE ${quoted} END`;
    }
    case "decimal": {
      const finite = dialect.grouping?.finiteNumber;
      if (finite !== undefined) return finite.replaceAll("{x}", () => quoted);
      // `x - x = 0` is met only by a finite number.
      return `CASE WHEN ${quoted} - ${quoted} = 0 THEN ${quoted} END`;
    }
    case "float": {
      // If the source's text rounds, the value as is is what the connector delivers.
      if (dialect.grouping?.textRoundsFloats === true) return quoted;
      // By its text: that way a short precision number adds up the same as in the engine. Writing
      // it and reading it again is the most expensive thing of the row: it goes once, and if it is
      // finite it is looked at in the number.
      const named = dialect.parameterTypes?.float ?? "double precision";
      return `CASE WHEN ${quoted} - ${quoted} = 0 THEN CAST(${exactText()} AS ${named}) END`;
    }
    case "date":
    case "datetime": {
      const { first, last } = dateBoundsSql(dialect, type);
      return `CASE WHEN ${quoted} >= ${first} AND ${quoted} <= ${last} THEN ${quoted} END`;
    }
    default:
      return quoted;
  }
}
