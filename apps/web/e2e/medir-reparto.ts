/**
 * How long one person's small shape waits while another occupies the two threads with heavy shapes (ADR 0175,
 * reproduction of the review). It is not a test: it says what was measured and exits.
 *
 *   pnpm --filter @mixto/web exec tsx e2e/medir-reparto.ts [small|medium|large]
 *
 * With the factory `ShapeRunner` of the size (without it, the small one): person A asks twice for 12 heavy
 * shapes over 100,000 rows, and right after person B asks for a count over 2 rows. It prints when B comes out
 * and when A's requests finish. The data is made up.
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { SIZE_NAMES } from "@mixto/core";
import type { ShapeRequest } from "@mixto/query";
import { ShapeRunner, shapePoolOf } from "../src/server/shape-runner";

const DAY_MS = 86_400_000;
const columns = [
  { name: "tienda", type: "text" as const },
  { name: "momento", type: "datetime" as const },
  { name: "monto", type: "decimal" as const },
  { name: "cliente", type: "integer" as const },
];
const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, i) => [
    `Tienda ${i % 7}`,
    new Date(Date.UTC(2026, 0, 1) + (i % 90) * DAY_MS + i * 1000).toISOString().replace(".000", ""),
    `${i % 1000}.${String(i % 100).padStart(2, "0")}`,
    i % 211,
  ]);
const heavy: ShapeRequest = {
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
const count: ShapeRequest = {
  shape: { measures: [{ name: "n", agg: "count_rows" }] },
  slots: { campos: ["n"] },
};
const context = { timezone: "Etc/GMT+3", locale: "es", variables: {} };
// Here the thread file is TypeScript: it is run with its loader, as in the tests.
const loader = pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm")).href;
// The threads of the size asked for (`pnpm … medir-reparto.ts [small|medium|large]`; without it, the
// small one).
const sizeText = process.argv[2] ?? "small";
const size = SIZE_NAMES.find((name) => name === sizeText);
if (size === undefined) throw new Error(`usage: medir-reparto.ts [${SIZE_NAMES.join("|")}]`);
const runner = new ShapeRunner({
  ...shapePoolOf({ INSTALLATION_SIZE: size }),
  workerOptions: { execArgv: ["--import", loader] },
});
const heavyJob = {
  input: { columns, rows: rowsOf(100_000), truncated: false },
  shapes: Array.from({ length: 12 }, (_, i): [string, ShapeRequest] => [`pesada-${i}`, heavy]),
  context,
};
const start = performance.now();
// A's two requests take the two threads right away; B's arrives behind.
const ofA = [runner.run(heavyJob, "persona-a"), runner.run(heavyJob, "persona-a")].map((run) =>
  run.then(() => performance.now() - start),
);
const ofB = await runner.run(
  { input: { columns, rows: rowsOf(2), truncated: false }, shapes: [["cuenta", count]], context },
  "persona-b",
);
const bMs = performance.now() - start;
const aMs = await Promise.all(ofA);
process.stdout.write(
  `B: ${ofB.get("cuenta")?.ok === true ? "bien" : "con error"} a los ${bMs.toFixed(0)} ms; A termina a los ${aMs.map((ms) => ms.toFixed(0)).join(" y ")} ms\n`,
);
await runner.close();
