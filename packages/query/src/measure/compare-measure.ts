/**
 * Cuánto agrega la comparación de período a las formas que ya se calculan (ADR 0162, «Costo,
 * medido»). No es una prueba: un tiempo depende de la máquina. Se corre a mano:
 *
 *   pnpm exec tsx packages/query/src/measure/compare-measure.ts <zona> [filas]
 *
 * La zona (IANA) es la del espacio de mentira: de ella depende leer un instante. Cada caso
 * compara dos resultados del mismo tamaño. «Dos formas» es lo que cuesta aplicar la forma a cada
 * uno, sin alinear: lo que hay de ahí a «comparar» es lo que agrega esta tarea. Los datos son
 * inventados y salen de una cuenta fija. Por defecto, 100.000 filas, el tope de fábrica.
 */
import type { CommonType, Row } from "@mixto/connectors";
import type { PageShape } from "@mixto/core";
import { type CompareInput, comparePeriod, planShift } from "../compare";
import { shapeResult } from "../shape";

const [timezone, rowsText = "100000"] = process.argv.slice(2);
if (timezone === undefined) throw new Error("usage: compare-measure.ts <timezone> [rows]");
const ROWS = Number(rowsText);
const RUNS = 5;
const DAY_MS = 86_400_000;

const result = (types: [string, CommonType][], rows: Row[]) => ({
  columns: types.map(([name, type]) => ({ name, type })),
  rows,
  truncated: false,
});

const dayOf = (epoch: number) => new Date(epoch).toISOString().slice(0, 10);
const instant = (epoch: number) => new Date(epoch).toISOString().replace(".000", "");

/**
 * Una fila por instante distinto, una por minuto: lo más caro de leer en una zona. Parten un día
 * después del principio: así caen dentro del rango en cualquier zona.
 */
const instants = (start: number) =>
  result(
    [
      ["momento", "datetime"],
      ["monto", "decimal"],
    ],
    Array.from({ length: ROWS }, (_, i) => [
      instant(start + DAY_MS + i * 60_000),
      `${i % 100_003}.25`,
    ]),
  );
/** Un año de días y muchas tiendas. */
const byDay = (start: number) =>
  result(
    [
      ["fecha", "date"],
      ["tienda", "text"],
      ["monto", "decimal"],
    ],
    Array.from({ length: ROWS }, (_, i) => [
      dayOf(start + (i % 365) * DAY_MS),
      `Tienda ${Math.floor(i / 365)}`,
      `${i % 100_003}.25`,
    ]),
  );

const sum = { name: "v", agg: "sum" as const, field: "monto" };
const CASES: [string, typeof byDay, PageShape][] = [
  ["total", byDay, { measures: [sum] }],
  ["un grupo por fila (día y tienda)", byDay, { groupBy: ["fecha", "tienda"], measures: [sum] }],
  [
    "200 grupos, 10 primeros con resto",
    byDay,
    {
      groupBy: ["tienda"],
      measures: [sum],
      sort: [{ field: "v", direction: "desc" }],
      limit: { count: 10, rest: true },
    },
  ],
  ["un instante distinto por fila", instants, { groupBy: ["momento"], measures: [sum] }],
];

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const time = (run: () => unknown) =>
  Math.round(
    median(
      Array.from({ length: RUNS }, () => {
        const start = performance.now();
        run();
        return performance.now() - start;
      }),
    ) ?? 0,
  );

const NOW = Date.UTC(2031, 0, 1);
const range = { from: "2031-01-01", to: "2031-12-31" };
console.log(`${ROWS} filas por lado, ${timezone}, Node ${process.version}, mediana de ${RUNS}`);
console.log("| Caso | Dos formas | Comparar |");
console.log("|---|---|---|");
for (const [name, build, shape] of CASES) {
  const current = build(NOW);
  const previous = build(NOW - 365 * DAY_MS);
  const input: CompareInput = {
    request: { shape, slots: { y: ["v"] } },
    context: { timezone, locale: "es", variables: {} },
    datasetMeasures: new Set(),
    path: "",
    // El rango de estos datos filtra por la fecha de cada caso (ADR 0176).
    rangeColumn: shape.groupBy?.find((field) => field === "fecha" || field === "momento") ?? null,
  };
  const plan = planShift({ kind: "shift", amount: 1, unit: "year" }, range);
  const shapes = time(() => {
    shapeResult(current, input.request, input.context);
    shapeResult(previous, input.request, input.context);
  });
  const compared = time(() => comparePeriod(input, current, previous, plan));
  console.log(`| ${name} | ${shapes} ms | ${compared} ms |`);
}
