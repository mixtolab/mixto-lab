/** With the same seed the same comes out, byte by byte, also in two different processes. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chooseFiscalEndMonth, fiscalDay } from "./calendar";
import { SCHEMA_VERSION } from "./config";
import { BRANDS, BUDGET_BRAND_NAMES, BUDGET_CHAIN_NAMES, CHAINS } from "./dimensions";
import { MANIFEST_FILE } from "./folder";
import { MANIFEST_VERSION, type Manifest, parseManifest } from "./generate";
import { TABLE_NAMES, type TableName } from "./schema";
import { createContext, runPartitions } from "./testing/partitions";
import { runInMemory, SHORT_CONFIG } from "./testing/run";
import { dayNumber, parseDate } from "./time";

const run = promisify(execFile);
const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
/** How long the command line is waited for before cutting it. */
const CLI_TIMEOUT_MS = 60_000;

let work: string;
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "mixto-referencia-"));
});
afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

/** Runs the command line in a process of its own and returns the hash of each written file. */
async function generateInProcess(seed: string, folder: string): Promise<Record<string, string>> {
  const config = join(work, `${folder}.json`);
  await writeFile(config, JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...SHORT_CONFIG, seed }));
  const output = join(work, folder);
  await run(
    process.execPath,
    ["--import", "tsx", "src/cli.ts", "csv", "--config", config, "--salida", output],
    { cwd: PACKAGE, timeout: CLI_TIMEOUT_MS, env: { ...process.env, INIT_CWD: work } },
  );
  const sums: Record<string, string> = {};
  for (const file of (await readdir(output)).sort()) {
    sums[file] = createHash("sha256")
      .update(await readFile(join(output, file)))
      .digest("hex");
  }
  return sums;
}

describe("determinismo", () => {
  it("dos procesos con la misma semilla escriben los mismos bytes; con otra, no", async () => {
    const [one, two, other] = await Promise.all([
      generateInProcess("semilla-uno", "a"),
      generateInProcess("semilla-uno", "b"),
      generateInProcess("semilla-dos", "c"),
    ]);
    // One file per table and the manifest.
    expect(Object.keys(one)).toHaveLength(TABLE_NAMES.length + 1);
    expect(two).toEqual(one);
    expect(other["ventas.csv"]).not.toBe(one["ventas.csv"]);
    expect(other["venta_lineas.csv"]).not.toBe(one["venta_lineas.csv"]);
    const manifest = parseManifest(await readFile(join(work, "a", MANIFEST_FILE), "utf8"));
    expect(manifest.tables.ventas.rows).toBeGreaterThan(500);
  }, 90_000);

  it("la suma de control no depende de lo que el proceso generó antes", async () => {
    const before = await runInMemory(SHORT_CONFIG);
    await runInMemory({ ...SHORT_CONFIG, seed: "otra" });
    const after = await runInMemory(SHORT_CONFIG);
    expect(after.manifest).toEqual(before.manifest);
  });

  it("una parte sale igual sola que después de muchas otras: el orden no cambia ningún valor", () => {
    const alone = runPartitions(createContext(SHORT_CONFIG), [parseDate("2026-08-03")]);
    // More days than fit in the hours memory, and then the first one again.
    const context = createContext(SHORT_CONFIG);
    runPartitions(
      context,
      Array.from({ length: 150 }, (_, i) => parseDate("2026-08-04") + i),
    );
    expect(runPartitions(context, [parseDate("2026-08-03")])).toEqual(alone);
    expect(alone.length).toBeGreaterThan(5);
  });

  it("la huella de una configuración conocida no cambia sin que se note", async () => {
    // If a change in the generator is on purpose, this hash is updated in the same change.
    const { manifest } = await runInMemory(SHORT_CONFIG);
    expect(manifest.checksum).toBe(
      "6e178caac3d621aa4b06ca82e0e29603c921a2fe31a9653550db0856d4310de8",
    );
  });

  it("un manifiesto de la versión 1 se lee en la 2, con la venta en el exterior en cero", async () => {
    // With `SHORT_CONFIG` and the shape the generator wrote before ADR 0219. The hashes are those
    // of today's data: if the tables that already existed change on purpose, it is redone.
    const text = await readFile(new URL("testing/manifiesto-v1.json", import.meta.url), "utf8");
    const old = JSON.parse(text) as Manifest;
    const converted = parseManifest(text);
    const current = (await runInMemory(SHORT_CONFIG)).manifest;

    expect(converted.schemaVersion).toBe(MANIFEST_VERSION);
    expect(Object.keys(converted.tables).sort()).toEqual([...TABLE_NAMES].sort());
    expect(converted.checksum).toBe(old.checksum);
    expect(converted.totals.international).toMatchObject({
      orders: 0,
      units: 0,
      baseAmount: "0.00",
      byCurrency: {},
    });
    // What already existed did not change a single row: each version 1 table comes out the same
    // today.
    for (const [name, summary] of Object.entries(old.tables)) {
      expect(current.tables[name as TableName], name).toEqual(summary);
    }
    const { international: _added, ...totals } = current.totals;
    expect(totals).toEqual(old.totals);
  });

  it("de un manifiesto de una versión que no conoce no adivina nada", () => {
    expect(() => parseManifest('{"schemaVersion":3}')).toThrow(
      "Versión de manifiesto no conocida: 3",
    );
    expect(() => parseManifest("{}")).toThrow("Versión de manifiesto no conocida");
  });
});

describe("calendario comercial", () => {
  it("parta cuando parta una historia de cuatro años, trae un año de 53 semanas entero", () => {
    const missing: string[] = [];
    for (let year = 2000; year <= 2060; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        const from = dayNumber(year, month, 1);
        const to = from + 1461;
        const end = chooseFiscalEndMonth(from, to);
        let found = false;
        for (let day = from; day <= to && !found; day += 7) {
          const fiscal = fiscalDay(day, end);
          found = fiscal.weeksInYear === 53 && day - (fiscal.week - 1) * 7 - 6 >= from;
        }
        if (!found) missing.push(`${year}-${month}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("cada semana va de lunes a domingo y no se salta ninguna", () => {
    let previous = fiscalDay(dayNumber(2022, 1, 1), 1);
    const wrong: number[] = [];
    for (let day = dayNumber(2022, 1, 2); day < dayNumber(2030, 1, 1); day += 1) {
      const fiscal = fiscalDay(day, 1);
      const monday = (day + 3) % 7 === 0;
      const advanced = fiscal.week !== previous.week || fiscal.year !== previous.year;
      if (advanced !== monday) wrong.push(day);
      previous = fiscal;
    }
    expect(wrong).toEqual([]);
  });
});

describe("listas que viven en dos lugares", () => {
  it("hay un nombre de presupuesto por cada cadena y cada marca", () => {
    expect(BUDGET_CHAIN_NAMES).toHaveLength(CHAINS.length);
    expect(BUDGET_BRAND_NAMES).toHaveLength(BRANDS.length);
  });
});
