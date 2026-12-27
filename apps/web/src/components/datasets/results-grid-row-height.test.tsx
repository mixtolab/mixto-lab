/**
 * El alto de fila es un token de componente que depende de la densidad del tema (ADR 0141): la
 * grilla lo recibe como número y con él dibuja las filas y reserva el alto de las que no dibuja.
 */
import { componentSizes } from "@mixto/core";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import es from "../../../messages/es.json";
import { ResultsGrid } from "./results-grid";
import { TableRowHeightProvider } from "./table-row-height";

const rows = Array.from({ length: 1000 }, (_, i) => [i + 1]);
const grid = <ResultsGrid columns={[{ name: "id", type: "integer" }]} rows={rows} />;

/** Los altos fijos de la tabla: las filas dibujadas y, al final, el hueco de las demás. */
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
    const height = componentSizes.tableRowHeight[d];
    const found = heights(<TableRowHeightProvider height={height}>{grid}</TableRowHeightProvider>);
    const gap = found.pop() ?? 0;
    expect(found.length).toBeGreaterThan(5);
    expect(new Set(found)).toEqual(new Set([height]));
    // Filas dibujadas más hueco: el alto de las mil.
    expect(gap + found.length * height).toBe(rows.length * height);
  });

  it("sin proveedor usa el de la densidad de fábrica", () => {
    expect(heights(grid)[0]).toBe(componentSizes.tableRowHeight.comfortable);
  });
});
