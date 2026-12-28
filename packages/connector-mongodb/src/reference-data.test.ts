/**
 * Los datos de referencia leídos desde MongoDB (ADR 0219): las tablas de la venta en el exterior,
 * guardadas como colecciones con los tipos propios de MongoDB, tienen que dar las mismas respuestas
 * que anuncia el generador.
 */
import type { CommonValue, Row } from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { type Run, runInMemory, SHORT_CONFIG, tallyOf } from "@mixto/reference-data/testing";
import { BSON, type Document } from "mongodb";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  createMongodbTestDatabase,
  MONGODB_URL_VARIABLE,
  readAll,
  type TestDatabase,
} from "./testing";

const TABLES = ["sucursales_exterior", "tipos_cambio", "productos", "pedidos_exterior"] as const;
type Name = (typeof TABLES)[number];
const DAYS: ReadonlySet<string> = new Set(["fecha", "fecha_local"]);

/** Como lo guardaría una aplicación: los días como fechas y los importes como decimales exactos. */
function documentOf(record: Readonly<Record<string, unknown>>): Document {
  return Object.fromEntries(
    Object.entries(record).map(([column, value]) => {
      if (value === null) return [column, null];
      if (DAYS.has(column)) return [column, new Date(`${value}T00:00:00Z`)];
      if (column === "importe" || column === "por_unidad") {
        return [column, BSON.Decimal128.fromString(String(value))];
      }
      return [column, value];
    }),
  );
}

serviceSuite("mongodb", [MONGODB_URL_VARIABLE], "datos de referencia", () => {
  let db: TestDatabase;
  let run: Run;

  beforeAll(async () => {
    [db, run] = await Promise.all([createMongodbTestDatabase(), runInMemory(SHORT_CONFIG)]);
  });
  afterAll(() => db?.drop());

  it("lee las colecciones y da las respuestas anunciadas", { timeout: 60_000 }, async () => {
    const records = {} as Record<Name, Record<string, Row[number]>[]>;
    for (const table of TABLES) {
      await db.admin.collection(table).insertMany(run.records(table).map(documentOf));
      const days = Object.keys(run.records(table)[0] ?? {}).filter((column) => DAYS.has(column));
      const read = await readAll(db.reader, {
        options: { collection: table },
        typeOverrides: Object.fromEntries(days.map((column) => [column, "date"])),
      });
      expect(read.rows).toHaveLength(run.records(table).length);
      records[table] = read.records.map((record): Record<string, CommonValue> => ({ ...record }));
    }
    expect(tallyOf(records, 2)).toEqual(run.manifest.totals.international);
  });
});
