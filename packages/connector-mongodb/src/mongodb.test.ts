/**
 * The connector against a real MongoDB (`TEST_MONGODB_URL`): which columns come out of documents
 * that are not all alike, what is done with what does not fit, and that cutting a read cuts the work
 * in the server too.
 */
import {
  type AnyConnector,
  type ConnectorSession,
  type ReadRequest,
  type ResultCursor,
  SourceError,
} from "@mixto/connectors";
import { serviceSuite } from "@mixto/connectors/testing/services";
import { BSON, type Document } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongodbConnector } from "./connector";
import type { MongodbConfig } from "./settings";
import {
  createMongodbTestDatabase,
  createSlowView,
  LIMITS,
  MONGODB_URL_VARIABLE,
  readAll,
  type TestDatabase,
  type TestRead,
  testContext,
} from "./testing";

async function failureOf(work: Promise<unknown>): Promise<SourceError> {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof SourceError)) throw new Error("expected a source error", { cause: error });
  return error;
}

serviceSuite("mongodb", [MONGODB_URL_VARIABLE], "MongoDB de verdad", () => {
  const connector: AnyConnector = createMongodbConnector();
  let db: TestDatabase;
  let next = 0;

  beforeAll(async () => {
    db = await createMongodbTestDatabase();
  });
  afterAll(() => db?.drop());

  /** A new collection with these documents; returns its name. */
  async function collectionOf(documents: readonly Document[]): Promise<string> {
    next += 1;
    const name = `prueba_${next}`;
    if (documents.length === 0) await db.admin.createCollection(name);
    else await db.admin.collection(name).insertMany([...documents]);
    return name;
  }
  /** A view of three thousand documents that takes twenty milliseconds on each: a whole minute. */
  async function slowViewOf(): Promise<string> {
    const base = await collectionOf(Array.from({ length: 3000 }, (_, i) => ({ n: i })));
    await createSlowView(db.admin, `${base}_lenta`, base, 20);
    return `${base}_lenta`;
  }
  const read = (collection: string, more: Omit<TestRead, "options"> & Partial<TestRead> = {}) =>
    readAll(db.reader, { ...more, options: { collection, ...more.options } });

  describe("las columnas", () => {
    it("aplana los documentos anidados y deja las listas como JSON", async () => {
      const name = await collectionOf([
        {
          cliente: {
            nombre: "Ana",
            direccion: { comuna: "Quillota", geo: { punto: { lat: 1.5 } } },
          },
          lineas: [{ sku: "A-1", cantidad: new BSON.Int32(2) }],
          total: BSON.Decimal128.fromString("1200.50"),
        },
        { cliente: { nombre: "Luis", correo: "luis@ejemplo.test" }, lineas: [], total: 10 },
      ]);
      const { types, records } = await read(name);
      expect(types).toEqual({
        _id: "text",
        "cliente.nombre": "text",
        "cliente.direccion.comuna": "text",
        "cliente.direccion.geo.punto": "json",
        "cliente.correo": "text",
        lineas: "json",
        total: "decimal",
      });
      expect(records[0]).toMatchObject({
        "cliente.nombre": "Ana",
        "cliente.direccion.comuna": "Quillota",
        "cliente.correo": null,
        lineas: [{ sku: "A-1", cantidad: 2 }],
        total: "1200.50",
      });
      expect(records[0]?._id).toMatch(/^[0-9a-f]{24}$/);
      expect(records[1]).toMatchObject({ "cliente.correo": "luis@ejemplo.test", total: "10" });
    });

    it("con 0 niveles deja todo lo anidado como JSON", async () => {
      const name = await collectionOf([{ cliente: { nombre: "Ana" } }]);
      const { types, records } = await read(name, { options: { flattenDepth: 0 } });
      expect(types).toEqual({ _id: "text", cliente: "json" });
      expect(records[0]?.cliente).toEqual({ nombre: "Ana" });
    });

    it("una colección vacía es una tabla sin filas", async () => {
      const { types, rows } = await read(await collectionOf([]));
      expect(types).toEqual({ _id: "text" });
      expect(rows).toEqual([]);
    });

    it("mira el comienzo y lo más reciente: un campo nuevo no se pierde", async () => {
      const documents = Array.from({ length: 500 }, (_, i) =>
        i < 480 ? { orden: i } : { orden: i, canal: "tienda" },
      );
      const name = await collectionOf(documents);
      const { types, rows } = await read(name, { options: { sampleDocuments: 20 } });
      expect(types).toEqual({ _id: "text", orden: "integer", canal: "text" });
      expect(rows).toHaveLength(500);
    });

    it("mirar cuesta los mismos viajes al servidor aunque se pidan lotes chicos", async () => {
      const name = await collectionOf(Array.from({ length: 2500 }, (_, i) => ({ n: i })));
      const session = await connector.open(db.reader, testContext());
      const { signal } = new AbortController();
      // On opening the read the documents were already looked at, and none is delivered yet.
      const requests = (maxBatchRows: number) =>
        db.requestsDuring(name, async () => {
          const request = { options: { collection: name }, limits: { ...LIMITS, maxBatchRows } };
          await (await session.read?.(request, { signal }))?.close();
        });
      const large = await requests(1000);
      expect(large).toBeGreaterThan(0);
      expect(await requests(10)).toBe(large);
      await session.close();
    });

    it("corrige el tipo de una columna, y la entrega aunque hoy nadie la traiga", async () => {
      const name = await collectionOf([
        { cuando: new Date("2026-05-04T23:30:00Z"), codigo: new BSON.Int32(7) },
      ]);
      const { types, records } = await read(name, {
        typeOverrides: { _id: "text", cuando: "date", codigo: "text", retirado: "integer" },
      });
      expect(types).toMatchObject({ cuando: "date", codigo: "text", retirado: "integer" });
      expect(records[0]).toMatchObject({ cuando: "2026-05-04", codigo: "7", retirado: null });
    });

    it("con las columnas de la vista previa fijadas, lee lo mismo", async () => {
      // The loads screen keeps the type of all the columns it showed.
      const name = await collectionOf([
        { detalle: { talla: "M" } },
        { detalle: ["suelto"] },
        { detalle: "texto" },
      ]);
      const preview = await read(name);
      expect(Object.keys(preview.types)).toContain("detalle.talla");
      const pinned = await read(name, { typeOverrides: preview.types });
      expect(pinned.records).toEqual(preview.records);
      expect(pinned.types).toEqual(preview.types);
    });
  });

  describe("lo que no estaba en los documentos que se miraron", () => {
    // The rare field goes in the middle: it is neither at the start nor among the most recent.
    const middle = () =>
      collectionOf(
        Array.from({ length: 101 }, (_, i) => (i === 50 ? { n: i, raro: true } : { n: i })),
      );

    it("un campo nuevo detiene la lectura y dice cuál es", async () => {
      const error = await failureOf(read(await middle(), { options: { sampleDocuments: 10 } }));
      expect(error.errorClass).toBe("configuration");
      expect(error.sourceMessage).toContain('"raro"');
      expect(error.message).not.toContain("raro");
    });

    it("si se eligió, lo deja fuera", async () => {
      const { types, rows } = await read(await middle(), {
        options: { sampleDocuments: 10, newFields: "leave_out" },
      });
      expect(types).toEqual({ _id: "text", n: "integer" });
      expect(rows).toHaveLength(101);
    });

    it("con 0 los mira todos y no hay sorpresas", async () => {
      const { types, rows } = await read(await middle(), { options: { sampleDocuments: 0 } });
      expect(types).toEqual({ _id: "text", n: "integer", raro: "boolean" });
      expect(rows).toHaveLength(101);
    });

    it("un valor que no cabe en el tipo es un error que nombra la columna, no el valor", async () => {
      const name = await collectionOf([{ total: 1 }, { total: "valor-secreto" }]);
      const error = await failureOf(read(name, { typeOverrides: { total: "integer" } }));
      expect(error.errorClass).toBe("configuration");
      expect(error.sourceMessage).toContain('"total"');
      expect(JSON.stringify([error.message, error.sourceMessage])).not.toContain("valor-secreto");
    });
  });

  it("un número que perdería cifras fuera de lo que se miró detiene la lectura", async () => {
    for (const value of [
      BSON.Long.fromString("9007199254740993"),
      BSON.Decimal128.fromString("1234567890123456789.123456789012345"),
    ]) {
      const name = await collectionOf(
        Array.from({ length: 30 }, (_, i) => ({ v: i === 15 ? value : 1.5 })),
      );
      const error = await failureOf(read(name, { options: { sampleDocuments: 4 } }));
      expect(error.errorClass).toBe("configuration");
      expect(error.sourceMessage).toContain('column "v"');
      // Looking at all of them, the column is decimal and the value arrives whole.
      const all = await read(name, { options: { sampleDocuments: 0 } });
      expect(all.types.v).toBe("decimal");
      expect(all.records.map((record) => record.v)).toContain(value.toString());
    }
  });

  describe("la condición", () => {
    it("lee solo lo que cumple, con fechas, identificadores y números largos", async () => {
      const id = new BSON.ObjectId();
      const long = BSON.Long.fromString("9007199254740993");
      const name = await collectionOf([
        { _id: id, cuando: new Date("2026-01-31T00:00:00Z"), folio: long },
        { cuando: new Date("2025-01-31T00:00:00Z"), folio: BSON.Long.fromNumber(1) },
      ]);
      for (const filter of [
        '{"cuando": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}}',
        `{"_id": {"$oid": "${id.toHexString()}"}}`,
        '{"folio": {"$numberLong": "9007199254740993"}}',
      ]) {
        const { records } = await read(name, { options: { filter } });
        expect(records, filter).toHaveLength(1);
        expect(records[0]).toMatchObject({ _id: id.toHexString(), folio: "9007199254740993" });
      }
    });

    it("una condición que MongoDB no entiende es un error claro", async () => {
      const name = await collectionOf([{ n: 1 }]);
      const error = await failureOf(read(name, { options: { filter: '{"n": {"$noexiste": 1}}' } }));
      expect(error.errorClass).toBe("configuration");
      expect(error.sourceMessage).toContain("$noexiste");
    });
  });

  describe("los topes", () => {
    it("no entrega más filas ni lotes más grandes que lo pedido", async () => {
      const name = await collectionOf(Array.from({ length: 50 }, (_, i) => ({ n: i })));
      const { rows } = await read(name, { limits: { maxRows: 23, maxBatchRows: 5 } });
      expect(rows).toHaveLength(23);
    });

    it("pasarse de los bytes es un error, y lo leído queda contado", async () => {
      const name = await collectionOf(
        Array.from({ length: 50 }, () => ({ relleno: "x".repeat(1000) })),
      );
      const error = await failureOf(read(name, { limits: { maxBytesRead: 10_000 } }));
      expect(error.errorClass).toBe("limit_exceeded");
      const { bytesRead } = await read(name, { limits: { maxBytesRead: 100_000 } });
      expect(bytesRead).toBeGreaterThan(50_000);
    });

    it("el plazo corta la lectura", async () => {
      const error = await failureOf(read(await slowViewOf(), { limits: { timeoutMs: 800 } }));
      expect(error.errorClass).toBe("timeout");
      await expect.poll(() => db.activeWork(), { timeout: 3000 }).toBe(0);
    });
  });

  describe("cortar", () => {
    async function openRead(
      signal: AbortSignal,
      request: ReadRequest,
    ): Promise<{ session: ConnectorSession; cursor: Promise<ResultCursor> }> {
      const session = await connector.open(db.reader, testContext());
      if (session.read === undefined) throw new Error("the session has no read");
      return { session, cursor: session.read(request, { signal }) };
    }

    it("cancelar mientras elige las columnas detiene al servidor", async () => {
      const abort = new AbortController();
      const { session, cursor } = await openRead(abort.signal, {
        options: { collection: await slowViewOf() },
        limits: LIMITS,
      });
      const failed = cursor.then(
        () => "opened",
        () => "stopped",
      );
      await expect.poll(() => db.activeWork(), { timeout: 5000 }).toBeGreaterThan(0);
      abort.abort(new Error("ya no"));
      expect(await failed).toBe("stopped");
      await expect.poll(() => db.activeWork(), { timeout: 3000 }).toBe(0);
      await session.close();
    });

    it("cerrar a medio leer no deja cursores en el servidor, y la sesión sigue sirviendo", async () => {
      const collection = await collectionOf(Array.from({ length: 5000 }, (_, i) => ({ n: i })));
      const { signal } = new AbortController();
      const request = { options: { collection }, limits: { ...LIMITS, maxBatchRows: 10 } };
      const { session, cursor } = await openRead(signal, request);
      const opened = await cursor;
      expect(await opened.next()).toHaveLength(10);
      expect(await db.openCursors()).toBe(1);
      await opened.close();
      expect(await db.openCursors()).toBe(0);
      const again = await session.read?.(request, { signal });
      expect(await again?.next()).toHaveLength(10);
      await session.close();
      expect(await db.openCursors()).toBe(0);
    });

    it("cerrar la sesión corta lo que esté corriendo", async () => {
      const { session, cursor } = await openRead(new AbortController().signal, {
        options: { collection: await slowViewOf() },
        limits: LIMITS,
      });
      const failed = cursor.then(
        () => "opened",
        () => "stopped",
      );
      await expect.poll(() => db.activeWork(), { timeout: 5000 }).toBeGreaterThan(0);
      await session.close();
      expect(await failed).toBe("stopped");
      await expect.poll(() => db.activeWork(), { timeout: 3000 }).toBe(0);
    });

    it("cancelar una lectura no toca otra de la misma cuenta", async () => {
      const collection = await collectionOf(Array.from({ length: 5000 }, (_, i) => ({ n: i })));
      const abort = new AbortController();
      const slow = await openRead(abort.signal, {
        options: { collection: await slowViewOf() },
        limits: LIMITS,
      });
      slow.cursor.catch(() => {});
      const other = await openRead(new AbortController().signal, {
        options: { collection },
        limits: { ...LIMITS, maxBatchRows: 100 },
      });
      const cursor = await other.cursor;
      let count = (await cursor.next())?.length ?? 0;
      abort.abort(new Error("ya no"));
      await slow.session.close();
      for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
        count += batch.length;
      }
      expect(count).toBe(5000);
      await cursor.close();
      await other.session.close();
    });
  });

  describe("lo que se dice cuando algo está mal", () => {
    it("una colección que no existe nombra las que sí", async () => {
      const name = await collectionOf([{ n: 1 }]);
      const error = await failureOf(read("no_existe"));
      expect(error.errorClass).toBe("configuration");
      expect(error.sourceMessage).toContain(`"${name}"`);
    });

    it("una cuenta que lee una sola colección la lee, y no ve las demás", async () => {
      const [open, hidden] = [await collectionOf([{ n: 1 }]), await collectionOf([{ n: 2 }])];
      const account = await db.account([
        { resource: { db: db.name, collection: open }, actions: ["find"] },
      ]);
      const { rows } = await readAll(account, { options: { collection: open } });
      expect(rows).toHaveLength(1);
      const error = await failureOf(readAll(account, { options: { collection: hidden } }));
      expect(error.sourceMessage).toContain(`"${open}"`);
    });

    it("una base mal escrita lo dice al probar la conexión", async () => {
      const config = { ...db.writer, database: `${db.name}_otra` };
      const report = await connector.test(config, testContext());
      expect(report.ok).toBe(false);
      expect(report.steps.at(-1)).toMatchObject({ step: "read", status: "failed" });
    });

    it("sin credencial, un servidor que la pide falla al identificarse", async () => {
      const config: MongodbConfig = {
        servers: db.reader.servers,
        database: db.name,
        authType: "none",
        readFrom: "primary",
        sslMode: "disable",
      };
      const report = await connector.test(config, testContext());
      expect(report.steps.at(-1)).toMatchObject({
        step: "authenticate",
        status: "failed",
        error: { errorClass: "authentication" },
      });
    });

    it("pedir cifrado a un servidor que no cifra lo dice, sin mandar la credencial en claro", async () => {
      const report = await connector.test({ ...db.reader, sslMode: "require" }, testContext());
      expect(report.ok).toBe(false);
      const step = report.steps.at(-1);
      expect(step).toMatchObject({ step: "connect", status: "failed" });
      expect(JSON.stringify(step)).toContain("elige «No cifrar»");
    });
  });

  it("dice si la credencial puede escribir", async () => {
    await collectionOf([{ n: 1 }]);
    expect(await connector.test(db.reader, testContext())).toMatchObject({
      ok: true,
      writeAccess: "not_detected",
      sourceVersion: expect.stringMatching(/^MongoDB \d/),
    });
    expect(await connector.test(db.writer, testContext())).toMatchObject({
      ok: true,
      writeAccess: "detected",
    });
  });
});
