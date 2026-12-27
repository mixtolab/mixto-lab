"use client";

import { useTranslations } from "next-intl";
import type { ComparisonDto } from "@/lib/dataset-api";
import { useAppFormat } from "@/lib/use-format";

const LINE_STYLE = {
  same: "",
  added: "bg-success/15",
  removed: "bg-danger/15",
} as const;

const LINE_SIGN = { same: " ", added: "+", removed: "-" } as const;

/** Las partes de un parámetro que la comparación nombra, cada una con su texto en `compare.fields`. */
const FIELDS = [
  "label",
  "required",
  "type",
  "default",
  "validation",
  "options",
  "itemType",
  "column",
] as const;
type Field = (typeof FIELDS)[number];
const isField = (name: string): name is Field => (FIELDS as readonly string[]).includes(name);

const COLUMN_FIELDS = ["label", "format", "decimals", "currency", "unit", "role"] as const;
type ColumnField = (typeof COLUMN_FIELDS)[number];
const isColumnField = (name: string): name is ColumnField =>
  (COLUMN_FIELDS as readonly string[]).includes(name);

/** Lo que cambió entre dos versiones: la consulta línea por línea, los parámetros y las columnas. */
export function ComparisonView({ comparison }: { comparison: ComparisonDto }) {
  const t = useTranslations("datasets.compare");
  const typeName = useTranslations("datasets.grid.types");
  const format = useAppFormat();
  // Qué cambió de un parámetro, dicho en el idioma de la pantalla y no con la clave guardada.
  const fieldNames = (fields: readonly string[]): string =>
    format.list([...new Set(fields.map((f) => t(`fields.${isField(f) ? f : "other"}`)))]);
  const columnFieldNames = (fields: readonly string[]): string =>
    format.list(fields.flatMap((f) => (isColumnField(f) ? [t(`columnFields.${f}`)] : [])));
  if (comparison.identical) {
    return <p className="text-body text-muted-foreground">{t("identical")}</p>;
  }
  const { query, parameters, columns } = comparison;
  const parametersChanged =
    parameters.added.length +
      parameters.removed.length +
      parameters.changed.length +
      (parameters.reordered ? 1 : 0) >
    0;
  const columnsChanged =
    columns.added.length +
      columns.removed.length +
      columns.changed.length +
      columns.adjusted.length +
      (columns.reordered ? 1 : 0) >
    0;

  return (
    <div className="flex flex-col gap-5">
      {query.changed ? (
        <section className="flex flex-col gap-2">
          <h4 className="text-body font-emphasis">{t("query")}</h4>
          {query.lines === null ? (
            <p className="text-body text-muted-foreground">{t("queryTooLong")}</p>
          ) : (
            <figure aria-label={t("queryDiff")}>
              <pre className="max-h-96 overflow-auto rounded-theme border bg-surface py-1 font-mono text-caption text-surface-foreground">
                {query.lines.map((line, index) => (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: las líneas pueden repetirse
                    key={index}
                    data-kind={line.kind}
                    className={`flex whitespace-pre-wrap px-3 ${LINE_STYLE[line.kind]}`}
                  >
                    <span aria-hidden className="w-4 shrink-0 select-none text-muted-foreground">
                      {LINE_SIGN[line.kind]}
                    </span>
                    <span className="sr-only">{t(`line.${line.kind}`)} </span>
                    <span>{line.text}</span>
                  </div>
                ))}
              </pre>
            </figure>
          )}
        </section>
      ) : null}

      {parametersChanged ? (
        <section className="flex flex-col gap-2">
          <h4 className="text-body font-emphasis">{t("parameters")}</h4>
          <ul className="flex list-disc flex-col gap-1 break-words pl-5 text-body">
            {parameters.added.map((name) => (
              <li key={`a-${name}`}>{t("parameterAdded", { name })}</li>
            ))}
            {parameters.removed.map((name) => (
              <li key={`r-${name}`}>{t("parameterRemoved", { name })}</li>
            ))}
            {parameters.changed.map((change) => (
              <li key={`c-${change.name}`}>
                {t("parameterChanged", { name: change.name, fields: fieldNames(change.fields) })}
              </li>
            ))}
            {parameters.reordered ? <li>{t("parametersReordered")}</li> : null}
          </ul>
        </section>
      ) : null}

      {columnsChanged ? (
        <section className="flex flex-col gap-2">
          <h4 className="text-body font-emphasis">{t("columns")}</h4>
          <ul className="flex list-disc flex-col gap-1 break-words pl-5 text-body">
            {columns.added.map((c, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: un nombre de columna puede repetirse
              <li key={`a-${index}`}>
                {t("columnAdded", { name: c.name, type: typeName(c.type) })}
              </li>
            ))}
            {columns.removed.map((c, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: un nombre de columna puede repetirse
              <li key={`r-${index}`}>
                {t("columnRemoved", { name: c.name, type: typeName(c.type) })}
              </li>
            ))}
            {columns.changed.map((c, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: un nombre de columna puede repetirse
              <li key={`c-${index}`}>
                {t("columnChanged", { name: c.name, from: typeName(c.from), to: typeName(c.to) })}
              </li>
            ))}
            {columns.adjusted.map((c, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: un nombre de columna puede repetirse
              <li key={`j-${index}`}>
                {t("columnAdjusted", { name: c.name, fields: columnFieldNames(c.fields) })}
              </li>
            ))}
            {columns.reordered ? <li>{t("columnsReordered")}</li> : null}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
