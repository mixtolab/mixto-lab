/**
 * What happens when the heaviest shape the document admits runs in its thread with a given memory
 * cap (ADR 0175). It is not a test: it says the result and exits.
 *
 *   pnpm --filter @mixto/web exec tsx e2e/medir-forma-hilo.ts <MiB of memory> <rows>
 *
 * Prints «ok», or the shape error if the thread passed the cap. With a cap very small for the rows,
 * V8 may abort the whole process (`FATAL ERROR: Reached heap limit`, exit 134): it is what the ADR
 * notes as an assumption of the memory cap, and it is measured with this same command.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { ShapeRunner } from "../src/server/shape-runner";

const [memoryText, rowsText] = process.argv.slice(2);
if (memoryText === undefined || rowsText === undefined) {
  throw new Error("usage: medir-forma-hilo.ts <MiB> <rows>");
}
const DAY_MS = 86_400_000;
const columns = [
  { name: "tienda", type: "text" as const },
  { name: "momento", type: "datetime" as const },
  { name: "monto", type: "decimal" as const },
  { name: "cliente", type: "integer" as const },
];
const rows = Array.from({ length: Number(rowsText) }, (_, i) => [
  `Tienda ${i % 7}`,
  new Date(Date.UTC(2026, 0, 1) + (i % 90) * DAY_MS + i * 1000).toISOString().replace(".000", ""),
  `${i % 1000}.${String(i % 100).padStart(2, "0")}`,
  i % 211,
]);
const heavy = {
  shape: {
    groupBy: ["momento", "tienda"],
    measures: Array.from({ length: 50 }, (_, i) => ({
      name: `m${i}`,
      agg: "count_distinct" as const,
      field: "cliente",
    })),
    calculated: Array.from({ length: 50 }, (_, i) => ({
      name: `s${i}`,
      op: "share" as const,
      field: `m${i}`,
    })),
    sort: [{ field: "m0", direction: "desc" as const }],
  },
  slots: { campos: ["tienda", "m0", "s0"] },
};
// Here the thread file is TypeScript: it is run with its loader, as in the tests.
const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm")).href;
const runner = new ShapeRunner({
  size: 1,
  memoryMb: Number(memoryText),
  // What is measured is the thread cap: that of the rows in progress does not cut first (there is
  // only one).
  rowsMb: 65_536,
  workerOptions: { execArgv: ["--import", loader] },
});
const outcomes = await runner.run(
  {
    input: { columns, rows, truncated: false },
    shapes: [["pesada", heavy]],
    context: { timezone: "Etc/GMT+3", locale: "es", variables: {} },
  },
  "persona-de-medida",
);
const outcome = outcomes.get("pesada");
process.stdout.write(
  `memoria ${memoryText} MiB, ${rowsText} filas: ${
    outcome?.ok ? "ok" : JSON.stringify(outcome?.ok === false ? outcome.error.details : outcome)
  }\n`,
);
await runner.close();
