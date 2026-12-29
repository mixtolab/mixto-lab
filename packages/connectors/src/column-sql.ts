import { AppError } from "@mixto/core";
import type { SqlDialect } from "./manifest";
import type { CommonType } from "./values";

/** Los límites de lo que un valor puede ser: fuera de ellos el conector entrega nulo. */
const DATE_BOUNDS = {
  date: ["date", "0001-01-01", "9999-12-31"],
  datetime: ["timestamp", "0001-01-01 00:00:00", "9999-12-31 23:59:59.999999"],
} as const;

/** La primera y la última fecha que el conector entrega, escritas para la fuente. */
export function dateBoundsSql(
  dialect: SqlDialect,
  type: "date" | "datetime",
): { readonly first: string; readonly last: string } {
  const [standard, from, to] = DATE_BOUNDS[type];
  const named = dialect.parameterTypes?.[type] ?? standard;
  return { first: `CAST('${from}' AS ${named})`, last: `CAST('${to}' AS ${named})` };
}

/**
 * Un valor escrito de forma que la fuente lo compare letra por letra o byte por byte (`distinctText`,
 * `distinctBinary`). `written` es la columna ya leída (`columnValueSql`) o la marca de un parámetro. El de
 * los demás tipos, y donde la fuente no junta valores distintos, queda igual.
 */
export function comparedSql(dialect: SqlDialect, type: CommonType, written: string): string {
  const { distinctText, distinctBinary } = dialect.grouping ?? {};
  const template = type === "text" ? distinctText : type === "binary" ? distinctBinary : undefined;
  return template === undefined ? written : template.replaceAll("{x}", () => written);
}

/**
 * El valor de una columna escrito en la fuente como lo entregaría el conector (ADR 0226): un `NaN`,
 * un infinito, un `null` de JSON o una fecha fuera de los años 0001 a 9999 es nulo, y el texto se
 * compara letra por letra. `quoted` es el nombre ya citado. Pide un dialecto con `grouping`.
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
      // Sin los espacios de JSON, que el tipo `json` guarda tal como se escribieron. Con
      // `replace` porque no todas las fuentes leen igual `trim` de varios caracteres.
      const bare = [" ", "\t", "\n", "\r"].reduce(
        (text, blank) => `REPLACE(${text}, '${blank}', '')`,
        exactText(),
      );
      return `CASE WHEN ${bare} = 'null' THEN NULL ELSE ${quoted} END`;
    }
    case "decimal":
      // `x - x = 0` solo lo cumple un número finito.
      return `CASE WHEN ${quoted} - ${quoted} = 0 THEN ${quoted} END`;
    case "float": {
      // Si el texto de la fuente redondea, el valor tal cual es el que entrega el conector.
      if (dialect.grouping?.textRoundsFloats === true) return quoted;
      // Por su texto: así un número de precisión corta suma lo mismo que en el motor. Escribirlo y
      // volver a leerlo es lo más caro de la fila: va una vez, y si es finito se mira en el número.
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
