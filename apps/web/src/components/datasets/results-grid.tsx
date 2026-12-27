"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { RunColumnDto } from "@/lib/dataset-api";
import { cellView } from "@/lib/grid-cells";
import { rowWindow } from "@/lib/virtual-rows";
import { useTableRowHeight } from "./table-row-height";

const MIN_COLUMN_WIDTH = "10rem";

/**
 * La tabla de resultados: encabezado fijo, scroll en los dos sentidos y solo las filas visibles
 * en el árbol de la página, así que miles de filas no la vuelven lenta.
 *
 * Las columnas van por posición: la fuente puede repetir un nombre o darlo vacío.
 */
export function ResultsGrid({
  columns,
  rows,
  truncated = false,
}: {
  columns: readonly RunColumnDto[];
  rows: readonly (readonly unknown[])[];
  /** El resultado se cortó en el tope de filas: hay más de las que se ven. */
  truncated?: boolean;
}) {
  const t = useTranslations("datasets.grid");
  const rowHeight = useTableRowHeight();
  const viewport = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(384);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    setHeight(element.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const win = rowWindow({
    scrollTop,
    viewportHeight: height,
    rowHeight,
    total: rows.length,
  });
  const slice = rows.slice(win.start, win.end);
  const below = win.totalHeight - win.offsetTop - slice.length * rowHeight;

  return (
    <div className="flex flex-col gap-2">
      <section
        ref={viewport}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: hace falta para recorrer la tabla con el teclado
        tabIndex={0}
        aria-label={t("label")}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        className="h-96 overflow-auto rounded-theme border"
      >
        <table
          aria-rowcount={rows.length + 1}
          className="w-full table-fixed border-collapse text-body"
          style={{ minWidth: `calc(${columns.length} * ${MIN_COLUMN_WIDTH})` }}
        >
          <thead className="sticky top-0 layer-sticky bg-table-header text-table-header-foreground">
            <tr className="border-b text-left text-caption font-emphasis">
              {columns.map((column, c) => (
                <th
                  // biome-ignore lint/suspicious/noArrayIndexKey: las columnas van por posición y un nombre puede repetirse
                  key={c}
                  scope="col"
                  className="truncate px-3 py-2 font-emphasis"
                >
                  <span>{column.name === "" ? t("unnamed") : column.name}</span>
                  <span className="ml-2 font-regular">{t(`types.${column.type}`)}</span>
                  {column.masked === true ? (
                    <span className="ml-2 font-regular">{t("protected")}</span>
                  ) : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {win.offsetTop > 0 ? (
              <tr aria-hidden style={{ height: win.offsetTop }}>
                <td colSpan={columns.length} />
              </tr>
            ) : null}
            {slice.map((row, offset) => {
              const index = win.start + offset;
              return (
                <tr
                  key={index}
                  aria-rowindex={index + 2}
                  className="border-b"
                  style={{ height: rowHeight }}
                >
                  {columns.map((column, c) => {
                    // Una columna protegida llega vacía a quien no puede verla (ADR 0032): ese
                    // vacío no es un dato, y no se muestra como un nulo.
                    if (column.masked === true) {
                      return (
                        <td
                          // biome-ignore lint/suspicious/noArrayIndexKey: las columnas van por posición y un nombre puede repetirse
                          key={c}
                          className="truncate px-3 text-muted-foreground"
                        >
                          {t("protected")}
                        </td>
                      );
                    }
                    const cell = cellView(row[c], column.type);
                    return (
                      <td
                        // biome-ignore lint/suspicious/noArrayIndexKey: las columnas van por posición y un nombre puede repetirse
                        key={c}
                        className={`truncate px-3 ${cell.align === "end" ? "text-right numeric" : ""}`}
                        title={cell.text}
                      >
                        {cell.isNull ? (
                          <span className="text-muted-foreground">{t("null")}</span>
                        ) : (
                          cell.text
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {below > 0 ? (
              <tr aria-hidden style={{ height: below }}>
                <td colSpan={columns.length} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>
      <p className="text-caption text-muted-foreground">
        {t("count", { rows: rows.length })}
        {truncated ? ` ${t("truncated")}` : ""}
      </p>
    </div>
  );
}
