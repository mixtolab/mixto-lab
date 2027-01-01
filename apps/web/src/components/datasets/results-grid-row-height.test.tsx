/**
 * The row height is a component token that depends on the theme density (ADR 0141): the grid
 * receives it as a number and with it draws the rows and reserves the height of those it does not
 * draw.
 */
import { componentSizes } from "@mixto/core";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { shownColumns } from "@/lib/dataset-table/table-data";
import es from "../../../messages/es.json";
import { ResultsGrid } from "./results-grid";
import { TableRowHeightProvider } from "./table-row-height";

const rows = Array.from({ length: 1000 }, (_, i) => [i + 1]);
const columns = [{ name: "id", type: "integer" as const }];
const grid = (
  <ResultsGrid
    columns={columns}
    shown={shownColumns(columns, [])}
    rows={rows}
    environment={{ locale: "es", timeZone: "Etc/UTC", currency: "EUR" }}
  />
);

/** The fixed heights of the table: the drawn rows and, at the end, the gap of the rest. */
function heights(content: React.ReactNode): number[] {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
      {content}
    </NextIntlClientProvider>,
  );
  return [...html.matchAll(/style="height:(\d+)px"/g)].map((m) => Number(m[1]));
}

describe("alto de fila de la grilla", () => {
  it.each(["comfortable", "compact"] as const)("con densidad %s dibuja filas de ese alto", (d) => {
    const height = componentSizes.dataRowHeight[d];
    const found = heights(<TableRowHeightProvider height={height}>{grid}</TableRowHeightProvider>);
    const gap = found.pop() ?? 0;
    expect(found.length).toBeGreaterThan(5);
    expect(new Set(found)).toEqual(new Set([height]));
    // Drawn rows plus gap: the height of the thousand.
    expect(gap + found.length * height).toBe(rows.length * height);
  });

  it("sin proveedor usa el de la densidad de fábrica", () => {
    expect(heights(grid)[0]).toBe(componentSizes.dataRowHeight.comfortable);
  });
});
