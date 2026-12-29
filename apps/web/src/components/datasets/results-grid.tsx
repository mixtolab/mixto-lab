"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { RunColumnDto } from "@/lib/dataset-api";
import { cellView } from "@/lib/grid-cells";
import { rowWindow } from "@/lib/virtual-rows";
import { useTableRowHeight } from "./table-row-height";

const MIN_COLUMN_WIDTH = "10rem";

/**
 * The results table: fixed header, scroll in both directions and only the visible rows in the page
 * tree, so that thousands of rows do not make it slow.
 *
 * Columns go by position: the source may repeat a name or give it empty.
 */
export function ResultsGrid({
  columns,
  rows,
  truncated = false,
}: {
  columns: readonly RunColumnDto[];
  rows: readonly (readonly unknown[])[];
  /** The result was cut at the row cap: there are more than are seen. */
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
        // biome-ignore lint/a11y/noNoninteractiveTabindex: it is needed to move through the table with the keyboard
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
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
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
                    // A protected column arrives empty to whoever cannot see it (ADR 0032): that
                    // empty is not a piece of data, and is not shown as a null.
                    if (column.masked === true) {
                      return (
                        <td
                          // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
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
                        // biome-ignore lint/suspicious/noArrayIndexKey: columns go by position and a name may repeat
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
