/**
 * Los datos de referencia leídos desde un archivo en la nube (ADR 0219): los CSV de la venta en
 * el exterior, puestos en el almacén de objetos y en la carpeta en la nube de mentira, tienen que
 * dar las mismas respuestas que anuncia el generador.
 */
import type { AnyConnector, Row } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { csvLine } from "@mixto/reference-data";
import { type Run, runInMemory, SHORT_CONFIG, tallyOf } from "@mixto/reference-data/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { createRemoteFileConnector } from "./connector";
import {
  driveConfig,
  STORE_BUCKET,
  STORE_PREFIX,
  STORE_REGION,
  storeConfig,
} from "./testing/harness";
import { startSimulatedDrive } from "./testing/simulated-drive";
import { startSimulatedStore } from "./testing/simulated-store";

const TABLES = ["sucursales_exterior", "tipos_cambio", "productos", "pedidos_exterior"] as const;
type Name = (typeof TABLES)[number];

const LIMITS = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 30_000 };

let run: Run;
beforeAll(async () => {
  run = await runInMemory(SHORT_CONFIG);
});

/** El mismo texto que escribe el destino de archivos del generador. */
function csvOf(table: Name): string {
  const rows = run.rows(table);
  const names = Object.keys(run.records(table)[0] ?? {});
  return [csvLine(names), ...rows.map(csvLine)].join("");
}

async function readTables(config: Parameters<AnyConnector["open"]>[0]) {
  const connector: AnyConnector = createRemoteFileConnector();
  const session = await connector.open(config, {
    ...createTestContext(),
    network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
  });
  try {
    const records = {} as Record<Name, Record<string, Row[number]>[]>;
    for (const table of TABLES) {
      if (session.read === undefined) throw new Error('La sesión no trae "read"');
      const cursor = await session.read(
        { options: { file: `${table}.csv`, format: "auto", header: true }, limits: LIMITS },
        { signal: AbortSignal.timeout(LIMITS.timeoutMs) },
      );
      const read: Record<string, Row[number]>[] = [];
      try {
        for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
          for (const row of batch) {
            read.push(Object.fromEntries(cursor.columns.map((c, i) => [c.name, row[i] ?? null])));
          }
        }
      } finally {
        await cursor.close();
      }
      records[table] = read;
    }
    return records;
  } finally {
    await session.close();
  }
}

describe("datos de referencia por el conector de archivo remoto", () => {
  it("desde un almacén de objetos da las respuestas anunciadas", async () => {
    const store = await startSimulatedStore({ bucket: STORE_BUCKET, region: STORE_REGION });
    try {
      for (const table of TABLES) store.put(`${STORE_PREFIX}/${table}.csv`, csvOf(table));
      const folder = `${STORE_PREFIX}/`;
      const key = store.addKey({
        accessKeyId: "LLAVEREFERENCIA1",
        secretAccessKey: "secreto-inventado-de-referencia-0123456789",
        read: [folder],
        list: [folder],
      });
      const records = await readTables({
        ...storeConfig(store, key),
        testFile: "tipos_cambio.csv",
      });
      expect(tallyOf(records, 2)).toEqual(run.manifest.totals.international);
    } finally {
      await store.close();
    }
  });

  it("desde una carpeta en la nube da las respuestas anunciadas", async () => {
    const drive = await startSimulatedDrive();
    try {
      const account = drive.addAccount("lectora");
      const folder = drive.addFolder("referencia");
      folder.readers.add(account.email);
      for (const table of TABLES) drive.addFile(folder.id, `${table}.csv`, csvOf(table));
      const records = await readTables({
        ...driveConfig(drive, folder, account),
        testFile: "tipos_cambio.csv",
      });
      expect(tallyOf(records, 2)).toEqual(run.manifest.totals.international);
    } finally {
      await drive.close();
    }
  });
});
