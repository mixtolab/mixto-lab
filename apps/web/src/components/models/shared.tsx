"use client";

import type { DatasetColumn } from "@mixto/core";
import type { DataModel } from "@mixto/core/data-model";
import { Button } from "@mixto/ui";
import type { LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { Use } from "@/lib/model-editor/document";
import type { ModelDataset } from "@/lib/model-editor/types";

/** Lo que recibe cada parte del editor: el modelo que se está armando y cómo cambiarlo. */
export interface PartProps {
  model: DataModel;
  datasets: readonly ModelDataset[];
  onChange: (next: DataModel) => void;
}

/** Cómo se llama una pieza para la persona. */
export const titleOf = (name: string, piece: { label?: string | undefined } | undefined): string =>
  piece?.label ?? name;

export function datasetOf(
  datasets: readonly ModelDataset[],
  model: DataModel,
  table: string,
): ModelDataset | undefined {
  const id = model.tables[table]?.datasetId;
  return datasets.find((one) => one.id === id);
}

/** Cómo se llama una columna: su título, o su nombre si no tiene. */
export const columnName = (column: DatasetColumn): string => column.label ?? column.name;

export function columnTitle(dataset: ModelDataset | undefined, column: string): string {
  const found = dataset?.columns.find((one) => one.name === column);
  return found ? columnName(found) : column;
}

/** Los nombres, para la persona, de lo que usa una pieza que se quiere quitar. */
export function titlesOf(model: DataModel, uses: readonly Use[]): string {
  const titles = uses.map(({ kind, name }) => {
    if (kind === "relation") {
      const relation = model.relations[name];
      return relation
        ? `${titleOf(relation.from, model.tables[relation.from])} → ${titleOf(relation.to, model.tables[relation.to])}`
        : name;
    }
    if (kind === "dimension") return titleOf(name, model.dimensions[name]);
    if (kind === "measure") return titleOf(name, model.measures[name]);
    if (kind === "hierarchy") return titleOf(name, model.hierarchies[name]);
    return titleOf(name, model.tables[name]);
  });
  return titles.join(", ");
}

/** Una tarjeta del editor: su título, una línea que dice para qué es y su contenido. */
export function Part({
  title,
  intro,
  actions,
  children,
}: {
  title: string;
  intro: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col rounded-theme-large border bg-card text-card-foreground"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-body font-strong">{title}</h2>
          <p className="text-caption text-muted-foreground">{intro}</p>
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="border-t px-4 py-8 text-center text-muted-foreground">{children}</p>;
}

export interface ListRow {
  key: string;
  name: string;
  /** Una línea bajo el nombre. */
  note?: string | undefined;
  /** Lo de las columnas después del nombre, en el mismo orden que `columns`. */
  cells: readonly string[];
  /** Quién usa esta pieza, para la persona. Con alguno, no se puede quitar. */
  blockedBy?: string | undefined;
  onRemove: () => void;
  actions?: ReactNode;
}

/**
 * Las piezas ya armadas, en una tabla como las demás listas de la app. Si otra pieza usa una fila, no
 * se quita y dice cuáles, para que nada quede apuntando a algo que ya no está.
 */
export function ListTable({
  label,
  icon: Icon,
  columns,
  blockedKey,
  rows,
}: {
  label: string;
  icon: LucideIcon;
  /** Los encabezados: el del nombre primero. */
  columns: readonly string[];
  blockedKey?: "cuts" | "measures" | "data";
  rows: readonly ListRow[];
}) {
  const t = useTranslations("models");
  return (
    // `relative`: el encabezado «Acciones», que solo oyen los lectores de pantalla, no se escapa
    // de la caja que se desplaza.
    <div className="relative overflow-x-auto border-t">
      {/* Los textos de la persona bajan de línea: el ancho mínimo es el de la tabla, no el de ellos. */}
      <table aria-label={label} className="w-full min-w-xl text-body">
        <thead className="text-left text-muted-foreground">
          <tr className="h-10">
            {columns.map((column) => (
              <th key={column} scope="col" className="px-4 text-caption font-emphasis">
                {column}
              </th>
            ))}
            <th scope="col" className="px-4">
              <span className="sr-only">{t("actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t hover:bg-muted">
              <td className="px-4 py-2.5">
                <div className="flex items-center gap-3">
                  <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-theme bg-primary/15 text-primary">
                    <Icon aria-hidden className="size-4" />
                  </span>
                  <div className="min-w-32 max-w-sm wrap-anywhere">
                    <p className="font-emphasis">{row.name}</p>
                    {row.note ? (
                      <p className="text-caption text-muted-foreground">{row.note}</p>
                    ) : null}
                    {row.blockedBy && blockedKey ? (
                      <p className="text-caption text-muted-foreground">
                        {t(`${blockedKey}.inUse`, { uses: row.blockedBy })}
                      </p>
                    ) : null}
                  </div>
                </div>
              </td>
              {row.cells.map((cell, i) => (
                <td key={columns[i + 1]} className="px-4 py-2.5 text-muted-foreground">
                  <div className="min-w-24 max-w-sm wrap-anywhere">{cell}</div>
                </td>
              ))}
              <td className="px-4 py-2.5">
                <div className="flex justify-end gap-2">
                  {row.actions}
                  <Button variant="ghost" disabled={Boolean(row.blockedBy)} onClick={row.onRemove}>
                    {t("relations.remove")}
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
