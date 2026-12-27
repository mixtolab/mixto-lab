/**
 * Los datos de referencia, leídos por los conectores de la app (F2, tarea 27, ADR 0152): uno de
 * cada familia, tomados del registro como los toma la app. Los totales que anuncia el generador
 * tienen que salir de lo que cada conector entrega. Vive aquí porque solo la app lleva los
 * conectores: el paquete del generador no puede depender de ninguno (ADR 0081).
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReaderAccount } from "@mixto/connector-postgres/testing";
import type { AnyConnector, ResultCursor, Row, UploadedContent } from "@mixto/connectors";
import { createGuardedNetwork, DEFAULT_NETWORK_POLICY } from "@mixto/connectors/network";
import { createTestContext } from "@mixto/connectors/testing";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { createTestDatabase } from "@mixto/db/testing";
import {
  type Config,
  createApiService,
  loadIntoPostgres,
  type Manifest,
  SIZES,
  writeCsv,
  writeXlsx,
} from "@mixto/reference-data";
import { tallyOf } from "@mixto/reference-data/testing";
import { describe, expect, it } from "vitest";
import { buildConnectorRegistry } from "./connectors";

const CONFIG: Config = {
  seed: "referencia",
  from: "2026-08-01",
  cutoff: "2026-10-01T14:30:00Z",
  clock: { offsetMinutes: 60 },
  currencyDecimals: 2,
  size: { ...SIZES.chico, products: 20, ticketsPerStoreDay: 2, stockedVariants: 1, customers: 25 },
  missingDay: "2026-09-10",
};

const LIMITS = { maxRows: 1_000_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const signal = (): AbortSignal => AbortSignal.timeout(LIMITS.timeoutMs);

function connector(id: string): AnyConnector {
  const found = buildConnectorRegistry().get(id);
  if (found === undefined) throw new Error(`La app no lleva el conector "${id}"`);
  return found;
}

/** Los valores de cada fila, por el nombre de su columna. */
async function readAll(cursor: ResultCursor): Promise<Record<string, Row[number]>[]> {
  const records: Record<string, Row[number]>[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      for (const row of batch) {
        records.push(
          Object.fromEntries(cursor.columns.map((column, i) => [column.name, row[i] ?? null])),
        );
      }
    }
  } finally {
    await cursor.close();
  }
  return records;
}

/** Suma exacta de importes de dos decimales, en unidades mínimas. */
const minorSum = (values: readonly unknown[]): number =>
  values.reduce<number>((sum, value) => sum + Math.round(Number(value) * 100), 0);

/** Un método que la sesión solo trae si su familia lo declara. */
function declared<T>(method: T | undefined, name: string): T {
  if (method === undefined) throw new Error(`La sesión no trae "${name}"`);
  return method;
}

const announcedNet = (manifest: Manifest): number =>
  Math.round(Number(manifest.totals.sales.all.net) * 100);

serviceSuite("postgres", ["TEST_DATABASE_URL"], "datos de referencia por el conector SQL", () => {
  it("la consulta del conector de Postgres da los totales anunciados", async () => {
    const database = await createTestDatabase();
    const reader = await createReaderAccount(database.url);
    try {
      const manifest = await loadIntoPostgres(CONFIG, {
        connectionString: database.url,
        schema: "referencia",
      });
      const url = new URL(database.url);
      const sql = connector("postgres");
      const session = await sql.open(
        {
          host: url.hostname,
          port: Number(url.port || "5432"),
          database: url.pathname.slice(1),
          user: reader.user,
          password: reader.password,
          sslMode: "disable",
        },
        {
          ...createTestContext(),
          network: createGuardedNetwork({ policy: DEFAULT_NETWORK_POLICY }),
        },
      );
      try {
        const [totals] = await readAll(
          await declared(session.execute, "execute").call(
            session,
            {
              sql: "select sum(importe_neto) as net, count(*) as lines, sum(unidades) as units from referencia.venta_lineas",
              params: [],
              limits: LIMITS,
            },
            { signal: signal() },
          ),
        );
        expect(minorSum([totals?.net])).toBe(announcedNet(manifest));
        expect([Number(totals?.lines), Number(totals?.units)]).toEqual([
          manifest.totals.sales.all.lines,
          manifest.totals.sales.all.units,
        ]);
        const table = async (name: string) =>
          readAll(
            await declared(session.execute, "execute").call(
              session,
              { sql: `select * from referencia.${name}`, params: [], limits: LIMITS },
              { signal: signal() },
            ),
          );
        const international = tallyOf(
          {
            sucursales_exterior: await table("sucursales_exterior"),
            tipos_cambio: await table("tipos_cambio"),
            productos: await table("productos"),
            pedidos_exterior: await table("pedidos_exterior"),
          },
          CONFIG.currencyDecimals,
        );
        expect(international).toEqual(manifest.totals.international);
      } finally {
        await session.close();
      }
    } finally {
      await database.drop();
      await reader.drop();
    }
  }, 120_000);
});

/** Lee una tabla escrita como archivo, subida al conector de archivos como la sube una persona. */
async function readUpload(
  folder: string,
  name: string,
  typeOverrides: Record<string, "text"> = {},
): Promise<Record<string, Row[number]>[]> {
  const bytes = await readFile(join(folder, name));
  const upload: UploadedContent = {
    name,
    size: bytes.byteLength,
    async *stream() {
      yield bytes;
    },
  };
  const session = await connector("files").open({}, createTestContext());
  try {
    return await readAll(
      await declared(session.read, "read").call(
        session,
        { options: {}, upload, typeOverrides, limits: LIMITS },
        { signal: signal() },
      ),
    );
  } finally {
    await session.close();
  }
}

describe("datos de referencia por el conector de archivos", () => {
  it.each([
    ["csv", writeCsv],
    ["xlsx", writeXlsx],
  ] as const)(
    "lee los %s: los totales anunciados, y los textos raros tal como son",
    async (extension, write) => {
      const work = await mkdtemp(join(tmpdir(), "mixto-referencia-"));
      try {
        const folder = join(work, extension);
        const manifest = await write(CONFIG, folder);
        const read = (table: string, typeOverrides: Record<string, "text"> = {}) =>
          readUpload(folder, `${table}.${extension}`, typeOverrides);
        const lines = await read("venta_lineas");
        expect(lines.length).toBe(manifest.totals.sales.all.lines);
        expect(minorSum(lines.map((line) => line.importe_neto))).toBe(announcedNet(manifest));
        const products = await read("productos");
        expect(products.slice(0, 3).map((p) => p.nombre)).toEqual([
          'Olla "Ñandú" 100% acero',
          "Repisa O'Varela, pintada; medida única",
          "Caja con\nsalto de línea",
        ]);
        expect(products[3]?.nombre).toBe("=SUMA(1;1) martillo");
        expect(products[7]?.nombre).toBe("   Balde con espacios   ");
        const stores = await read("tiendas", { codigo: "text" });
        expect(stores[0]?.codigo).toBe("001");
        const international = tallyOf(
          {
            sucursales_exterior: await read("sucursales_exterior"),
            tipos_cambio: await read("tipos_cambio"),
            productos: products,
            pedidos_exterior: await read("pedidos_exterior"),
          },
          CONFIG.currencyDecimals,
        );
        expect(international).toEqual(manifest.totals.international);
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

describe("datos de referencia por el conector de API", () => {
  it("lee todas las páginas del servicio y suma lo mismo que anuncia el generador", async () => {
    const token = "ficha-inventada-de-referencia";
    const service = await createApiService(CONFIG, {
      token,
      tables: [
        "trafico",
        "presupuestos",
        "sucursales_exterior",
        "tipos_cambio",
        "productos",
        "pedidos_exterior",
      ],
    });
    const api = connector("http-json");
    const session = await api.open(
      { baseUrl: "https://referencia.example.test/v1", authType: "bearer", token },
      createTestContext({
        hosts: { "referencia.example.test": "203.0.113.5" },
        fetch: async (url, init) => service.handle(new Request(url, init)),
      }),
    );
    const read = async (table: string) =>
      readAll(
        await declared(session.read, "read").call(
          session,
          {
            options: {
              path: `/tablas/${table}`,
              recordsPath: "datos",
              pagination: "page",
              pageSize: 500,
            },
            limits: LIMITS,
          },
          { signal: signal() },
        ),
      );
    try {
      const traffic = await read("trafico");
      expect(traffic.length).toBe(service.manifest.tables.trafico.rows);
      expect(traffic.reduce((sum, row) => sum + Number(row.visitas ?? 0), 0)).toBe(
        service.manifest.totals.traffic.visitsAsLoaded,
      );
      const budgets = await read("presupuestos");
      expect(minorSum(budgets.map((row) => row.importe))).toBe(
        Math.round(Number(service.manifest.totals.budgets.amount) * 100),
      );
      const international = tallyOf(
        {
          sucursales_exterior: await read("sucursales_exterior"),
          tipos_cambio: await read("tipos_cambio"),
          productos: await read("productos"),
          pedidos_exterior: await read("pedidos_exterior"),
        },
        CONFIG.currencyDecimals,
      );
      expect(international).toEqual(service.manifest.totals.international);
    } finally {
      await session.close();
    }
  }, 60_000);
});
