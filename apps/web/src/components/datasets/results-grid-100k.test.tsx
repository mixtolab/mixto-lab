/**
 * "The grid shows 100,000 rows without jamming" (speed criterion of F1, task 21, ADR 0124), in the
 * part that does not depend on the clock: with 100,000 rows loaded, the grid has at most
 * `MAX_ROWS_IN_TREE` rows in the page tree, wherever they are and whatever the window height. What
 * does depend on time (frames while scrolling, long tasks when the rows arrive) is measured in
 * `e2e/medir-vara-f1.ts`, not here: no test of the suite waits or measures a deadline.
 *
 * The data is made up.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { shownColumns } from "@/lib/dataset-table/table-data";
import { rowWindow } from "@/lib/virtual-rows";
import es from "../../../messages/es.json";
import { ResultsGrid } from "./results-grid";

/** The cap the criterion promises: rows in the tree with 100,000 loaded. */
const MAX_ROWS_IN_TREE = 200;
const TOTAL = 100_000;
/** The factory row height, the one the grid uses without a provider (`table-row-height.tsx`). */
const ROW_HEIGHT = 32;

const columns = [
  { name: "id", type: "integer" as const },
  { name: "nombre", type: "text" as const },
  { name: "monto", type: "decimal" as const },
  { name: "fecha", type: "text" as const },
  { name: "estado", type: "text" as const },
  { name: "region", type: "text" as const },
  { name: "nota", type: "text" as const },
  { name: "creada", type: "text" as const },
];
const rows = Array.from({ length: TOTAL }, (_, i) => [
  i + 1,
  `Cliente ${i % 997}`,
  `${i % 1000}.50`,
  "2026-01-01",
  i % 2 === 0 ? "abierta" : "cerrada",
  "norte",
  `Nota número ${i}`,
  "2026-01-01T00:00:00Z",
]);

/** How many data rows there are in a grid HTML: each carries its `aria-rowindex`. */
function dataRowsIn(html: string): number {
  return html.split(' aria-rowindex="').length - 1;
}

function render(count: number): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
      <ResultsGrid
        columns={columns}
        shown={shownColumns(columns, [])}
        rows={rows.slice(0, count)}
        environment={{ locale: "es", timeZone: "Etc/UTC", currency: "EUR" }}
      />
    </NextIntlClientProvider>,
  );
}

describe("la grilla con 100.000 filas", () => {
  it("pinta unas pocas filas, no las 100.000, y conserva el alto de toda la tabla", () => {
    const html = render(TOTAL);
    const pintadas = dataRowsIn(html);
    expect(pintadas).toBeGreaterThan(0);
    expect(pintadas).toBeLessThanOrEqual(MAX_ROWS_IN_TREE);
    expect(html).toContain(`aria-rowcount="${TOTAL + 1}"`);
    expect(html).toContain("Cliente 0");
    expect(html).not.toContain("Nota número 99999");
  });

  it("en cualquier posición del desplazamiento y con ventanas muy altas, el árbol no pasa del tope", () => {
    const alto = TOTAL * ROW_HEIGHT;
    // A phone screen, a 4K monitor and a 4,000 px window.
    for (const viewportHeight of [600, 2160, 4000]) {
      const posiciones = [0, 1, 31, 32, 33, alto / 2, alto - viewportHeight, alto - 1, alto * 2];
      for (let paso = 0; paso <= 500; paso += 1) posiciones.push((alto / 500) * paso);
      for (const scrollTop of posiciones) {
        const ventana = rowWindow({
          scrollTop,
          viewportHeight,
          rowHeight: ROW_HEIGHT,
          total: TOTAL,
        });
        expect(ventana.end - ventana.start).toBeLessThanOrEqual(MAX_ROWS_IN_TREE);
        expect(ventana.totalHeight).toBe(alto);
        expect(ventana.start).toBeGreaterThanOrEqual(0);
        expect(ventana.end).toBeLessThanOrEqual(TOTAL);
      }
    }
  });

  it("al llegar al final todavía pinta las últimas filas", () => {
    const alto = TOTAL * ROW_HEIGHT;
    const ventana = rowWindow({
      scrollTop: alto,
      viewportHeight: 384,
      rowHeight: ROW_HEIGHT,
      total: TOTAL,
    });
    expect(ventana.end).toBe(TOTAL);
    expect(ventana.end - ventana.start).toBeGreaterThan(0);
  });

  it("el contador de la prueba distingue una grilla que pinta todo de una que no (control)", () => {
    // If `dataRowsIn` counted wrong, the first test would pass with any grid. Here it is checked
    // with a naive table that does paint each row: it has to give the total, and exceed the cap.
    const ingenua = `<table><thead><tr><th>x</th></tr></thead><tbody>${rows
      .slice(0, MAX_ROWS_IN_TREE + 50)
      .map((_, i) => `<tr aria-rowindex="${i}"><td>x</td></tr>`)
      .join("")}</tbody></table>`;
    expect(dataRowsIn(ingenua)).toBe(MAX_ROWS_IN_TREE + 50);
    expect(dataRowsIn(ingenua)).toBeGreaterThan(MAX_ROWS_IN_TREE);
  });
});
