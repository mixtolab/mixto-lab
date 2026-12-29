"use client";

import type { DatasetColumn } from "@mixto/core";
import type { DataModel } from "@mixto/core/data-model";
import { Button } from "@mixto/ui";
import type { LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { Use } from "@/lib/model-editor/document";
import type { ModelDataset } from "@/lib/model-editor/types";

/** What each part of the editor receives: the model being built and how to change it. */
export interface PartProps {
  model: DataModel;
  datasets: readonly ModelDataset[];
  onChange: (next: DataModel) => void;
}

/** What a piece is called for the person. */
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

/** What a column is called: its title, or its name if it has none. */
export const columnName = (column: DatasetColumn): string => column.label ?? column.name;

export function columnTitle(dataset: ModelDataset | undefined, column: string): string {
  const found = dataset?.columns.find((one) => one.name === column);
  return found ? columnName(found) : column;
}

/** The names, for the person, of what uses a piece one wants to remove. */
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

/** A card of the editor: its title, a line that says what it is for and its content. */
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
  /** A line under the name. */
  note?: string | undefined;
  /** What goes in the columns after the name, in the same order as `columns`. */
  cells: readonly string[];
  /** Who uses this piece, for the person. With any, it cannot be removed. */
  blockedBy?: string | undefined;
  onRemove: () => void;
  actions?: ReactNode;
}

/**
 * The already built pieces, in a table like the other lists of the app. If another piece uses a row,
 * it is not removed and it says which, so that nothing is left pointing to something no longer there.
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
  /** The headers: that of the name first. */
  columns: readonly string[];
  blockedKey?: "cuts" | "measures" | "data";
  rows: readonly ListRow[];
}) {
  const t = useTranslations("models");
  return (
    // `relative`: the «Acciones» header, which only screen readers hear, does not escape from the
    // scrolling box.
    <div className="relative overflow-x-auto border-t">
      {/* The person's texts wrap: the minimum width is that of the table, not theirs. */}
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
