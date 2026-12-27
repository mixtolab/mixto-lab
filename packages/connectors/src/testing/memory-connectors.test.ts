/**
 * Los dos conectores de mentira, usados de punta a punta como los usará el motor: se validan los
 * datos de la conexión contra el manifiesto, se prueba, se abre una sesión y se lee por lotes.
 */
import { describe, expect, it } from "vitest";
import type { ExecutionLimits, QueryParam, ResultCursor, UploadedContent } from "../connector";
import { missingSessionMethods } from "../connector";
import { sourceErrorClass, toSourceErrorData } from "../errors";
import { assertFieldValues } from "../fields";
import type { ConfigOf } from "../manifest";
import { isCommonValue, type Row } from "../values";
import {
  createMemoryRowsConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  MEMORY_ROWS_MANIFEST,
  MEMORY_SQL_MANIFEST,
  type MemorySourceOptions,
  SAMPLE_ADDRESS,
  SAMPLE_CUSTOMERS,
  SAMPLE_HOST,
  SAMPLE_ORDERS,
  SAMPLE_PASSWORD,
  SAMPLE_PORT,
} from "./index";

type Config = ConfigOf<typeof MEMORY_SQL_MANIFEST>;

const LIMITS: ExecutionLimits = { maxRows: 1000, maxBatchRows: 100, timeoutMs: 30_000 };
const ORDERS = 'select * from "tienda"."pedidos"';
const CUSTOMERS = 'select * from "tienda"."clientes"';

const configOf = (change: Partial<Config> = {}): Config => ({
  host: SAMPLE_HOST,
  port: SAMPLE_PORT,
  user: "lectora",
  password: SAMPLE_PASSWORD,
  ...change,
});

const contextOf = (options: Parameters<typeof createTestContext>[0] = {}) =>
  createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS }, ...options });

function setup(overrides: Partial<MemorySourceOptions> = {}) {
  const source = createSampleSource(overrides);
  return {
    source,
    sql: createMemorySqlConnector([source]),
    rows: createMemoryRowsConnector([source]),
    context: contextOf(),
  };
}

const call = (signal: AbortSignal = new AbortController().signal) => ({ signal });

/** Lee un resultado entero y lo cierra. */
async function readAll(cursor: ResultCursor): Promise<{ batches: number[]; rows: Row[] }> {
  const batches: number[] = [];
  const rows: Row[] = [];
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      batches.push(batch.length);
      rows.push(...batch);
    }
  } finally {
    await cursor.close();
  }
  return { batches, rows };
}

/** La clase del error de la fuente con que falla, o lo que haya lanzado si es otra cosa. */
async function classOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return sourceErrorClass(error) ?? error;
  }
  return "no falló";
}

function uploadOf(name: string, content: string | Uint8Array): UploadedContent {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return {
    name,
    size: bytes.length,
    // En dos pedazos, para probar que el texto se arma bien aunque un pedazo corte una letra.
    async *stream() {
      const half = Math.floor(bytes.length / 2);
      yield bytes.slice(0, half);
      yield bytes.slice(half);
    },
  };
}

describe("lo que se escribe en el formulario", () => {
  it("se valida contra los campos del manifiesto antes de llegar al conector", () => {
    const typed = { host: SAMPLE_HOST, user: "lectora", password: SAMPLE_PASSWORD };
    expect(assertFieldValues(MEMORY_SQL_MANIFEST.config.fields, typed)).toEqual(
      configOf({ port: 7000 }),
    );
  });
});

describe("probar una conexión", () => {
  it("con una credencial de solo lectura, pasa los cinco pasos", async () => {
    const { sql, context } = setup();
    expect(await sql.test(configOf(), context)).toEqual({
      ok: true,
      steps: [
        { step: "resolve", status: "passed" },
        { step: "connect", status: "passed" },
        { step: "authenticate", status: "passed" },
        { step: "read", status: "passed" },
        { step: "write_check", status: "passed" },
      ],
      writeAccess: "not_detected",
      sourceVersion: "memory 1.0",
    });
  });

  it("avisa cuando la credencial además puede escribir", async () => {
    const { sql, context } = setup();
    const report = await sql.test(configOf({ user: "editora" }), context);
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("detected");
  });

  it("pide el destino a la red del contexto, con el nombre que escribió la persona", async () => {
    const { sql, context } = setup();
    await sql.test(configOf(), context);
    expect(context.endpoints).toEqual([
      { host: SAMPLE_ADDRESS, port: SAMPLE_PORT, serverName: SAMPLE_HOST },
    ]);
  });

  it("un nombre de servidor que no existe falla en el primer paso", async () => {
    const { sql, context } = setup();
    const report = await sql.test(configOf({ host: "no-existe.ejemplo.test" }), context);
    expect(report.ok).toBe(false);
    expect(report.steps).toEqual([
      {
        step: "resolve",
        status: "failed",
        error: {
          errorClass: "unavailable",
          message: "Could not find the server by its name",
          sourceMessage: "host not found: no-existe.ejemplo.test",
        },
      },
    ]);
    expect(report.writeAccess).toBe("unknown");
  });

  it("un destino que la red no permite es un problema de configuración", async () => {
    const { sql } = setup();
    const context = contextOf({ blockedAddresses: [SAMPLE_ADDRESS] });
    const report = await sql.test(configOf(), context);
    expect(report.steps).toEqual([
      {
        step: "resolve",
        status: "failed",
        error: { errorClass: "configuration", message: "That destination is not allowed" },
      },
    ]);
  });

  it("si nadie atiende en ese puerto, falla al conectar", async () => {
    const { sql, context } = setup();
    const report = await sql.test(configOf({ port: 7001 }), context);
    expect(report.steps.map((step) => [step.step, step.status, step.error?.errorClass])).toEqual([
      ["resolve", "passed", undefined],
      ["connect", "failed", "unavailable"],
    ]);
  });

  it("una contraseña equivocada falla al presentar la credencial", async () => {
    const { sql, context } = setup();
    const report = await sql.test(configOf({ password: "otra-clave-9b2c" }), context);
    expect(report.ok).toBe(false);
    expect(report.steps.map((step) => [step.step, step.status, step.error?.errorClass])).toEqual([
      ["resolve", "passed", undefined],
      ["connect", "passed", undefined],
      ["authenticate", "failed", "authentication"],
    ]);
    expect(JSON.stringify(report)).not.toContain("otra-clave-9b2c");
  });

  it("una credencial que no puede leer falla en el paso de lectura", async () => {
    const { sql, context } = setup();
    const report = await sql.test(configOf({ user: "sin-permiso" }), context);
    expect(report.steps.at(-1)).toEqual({
      step: "read",
      status: "failed",
      error: {
        errorClass: "permission",
        message: "The credential is not allowed to read",
        sourceMessage: 'permission denied for user "sin-permiso"',
      },
    });
  });

  it("el conector de filas se prueba igual", async () => {
    const { rows, context } = setup();
    const report = await rows.test(configOf(), context);
    expect(report.ok).toBe(true);
    expect(report.steps).toHaveLength(5);
  });

  it("una falla que no es de la fuente no se disfraza de diagnóstico", async () => {
    const { sql } = setup();
    const bug = new TypeError("la red se rompió por dentro");
    const context = contextOf();
    const broken = {
      ...context,
      network: {
        ...context.network,
        endpoint: async () => {
          throw bug;
        },
      },
    };
    await expect(sql.test(configOf(), broken)).rejects.toBe(bug);
  });
});

describe("abrir y cerrar una sesión", () => {
  it("la sesión tiene los métodos que el manifiesto declara", async () => {
    const { sql, rows, context } = setup();
    const sqlSession = await sql.open(configOf(), context);
    const rowsSession = await rows.open(configOf(), context);
    expect(missingSessionMethods(MEMORY_SQL_MANIFEST, sqlSession)).toEqual([]);
    expect(missingSessionMethods(MEMORY_ROWS_MANIFEST, rowsSession)).toEqual([]);
    await sqlSession.close();
    await rowsSession.close();
  });

  it("cada sesión abierta se cierra, y cerrar dos veces no es un error", async () => {
    const { source, sql, context } = setup();
    const first = await sql.open(configOf(), context);
    const second = await sql.open(configOf(), context);
    expect(source.activity.openSessions).toBe(2);
    await first.close();
    await first.close();
    expect(source.activity.openSessions).toBe(1);
    await second.close();
    expect(source.activity.openSessions).toBe(0);
  });

  it("si la fuente rechaza la credencial, no queda ninguna sesión abierta", async () => {
    const { source, sql, context } = setup();
    expect(await classOf(() => sql.open(configOf({ password: "otra-clave-9b2c" }), context))).toBe(
      "authentication",
    );
    expect(await classOf(() => sql.open(configOf({ port: 7001 }), context))).toBe("unavailable");
    expect(source.activity.openSessions).toBe(0);
  });

  it("una sesión cerrada ya no atiende: usarla es una falla de quien llama", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    await session.close();
    await expect(
      session.execute({ sql: CUSTOMERS, params: [], limits: LIMITS }, call()),
    ).rejects.toMatchObject({ code: "internal" });
  });
});

describe("catálogo", () => {
  it("lista los recursos con su ruta, su clase y sus columnas", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const catalog = await session.introspect({ maxResources: 100 }, call());
    expect(catalog).toEqual({
      resources: [
        {
          path: ["tienda", "pedidos"],
          kind: "table",
          columns: SAMPLE_ORDERS.columns,
          rowCount: 3,
          description: "Pedidos de una tienda inventada",
        },
        {
          path: ["tienda", "clientes"],
          kind: "view",
          columns: SAMPLE_CUSTOMERS.columns,
          rowCount: 5,
        },
      ],
      truncated: false,
    });
    await session.close();
  });

  it("corta la lista y avisa cuando la fuente tiene más", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const catalog = await session.introspect({ maxResources: 1 }, call());
    expect(catalog.resources.map((resource) => resource.path)).toEqual([["tienda", "pedidos"]]);
    expect(catalog.truncated).toBe(true);
    await session.close();
  });

  it("una credencial que no puede leer no ve el catálogo", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf({ user: "sin-permiso" }), context);
    expect(await classOf(() => session.introspect({ maxResources: 100 }, call()))).toBe(
      "permission",
    );
    await session.close();
  });
});

describe("ejecutar una consulta", () => {
  it("entrega las columnas y cada valor en la forma única de su tipo", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const cursor = await session.execute({ sql: ORDERS, params: [], limits: LIMITS }, call());
    expect(cursor.columns).toEqual(SAMPLE_ORDERS.columns);
    const { rows } = await readAll(cursor);
    expect(rows).toEqual([
      [
        1,
        "Ana Rojas",
        "1234.5600000000",
        2.5,
        true,
        "2031-03-04",
        "2031-03-04T08:15:30.25Z",
        "10:15:30",
        { canal: "web", cupones: ["A1"] },
        "AQID",
      ],
      [
        // No cabe exacto en un número: viaja como texto, sin perder un dígito.
        "9007199254740993",
        "Íñigo Ñandú 東京 🧪",
        "-0.0000000001",
        // Lo que el tipo no puede representar llega como nulo.
        null,
        false,
        "2032-02-29",
        "2032-02-29T23:59:59Z",
        "23:59:59.5",
        [1, "dos", null],
        "",
      ],
      [3, null, null, null, null, null, null, null, null, null],
    ]);
    for (const row of rows) {
      row.forEach((value, index) => {
        const column = cursor.columns[index];
        expect(column && isCommonValue(column.type, value)).toBe(true);
      });
    }
    // Todo el resultado cabe en JSON sin cambiar.
    expect(JSON.parse(JSON.stringify(rows))).toEqual(rows);
    await session.close();
  });

  it("los valores viajan aparte del texto de la consulta", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const where = (column: string) => `${CUSTOMERS} where "${column}" = $1`;
    const run = async (text: string, param: QueryParam) =>
      (await readAll(await session.execute({ sql: text, params: [param], limits: LIMITS }, call())))
        .rows;

    expect(await run(where("region"), { name: "p1", type: "text", value: "norte" })).toEqual([
      ["Ana Rojas", "norte", 12],
      ["Marta Gil", "norte", 7],
    ]);
    // Un valor con comillas y punto y coma es solo un valor.
    expect(await run(where("nombre"), { name: "p1", type: "text", value: "O'Brien; --" })).toEqual([
      ["O'Brien; --", "sur", 1],
    ]);
    expect(await run(where("compras"), { name: "p1", type: "integer", value: 0 })).toEqual([
      ["Zoe Vidal", "centro", 0],
    ]);
    // Como en SQL: nada es igual a un valor nulo.
    expect(await run(where("region"), { name: "p1", type: "text", value: null })).toEqual([]);
    await session.close();
  });

  it("un entero grande sirve de parámetro en su forma de texto", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const cursor = await session.execute(
      {
        sql: `${ORDERS} where "id" = $1`,
        params: [{ name: "p1", type: "integer", value: "9007199254740993" }],
        limits: LIMITS,
      },
      call(),
    );
    const { rows } = await readAll(cursor);
    expect(rows.map((row) => row[1])).toEqual(["Íñigo Ñandú 東京 🧪"]);
    await session.close();
  });

  it("traduce cada rechazo de la fuente a su clase de error", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const run = (text: string, params: readonly QueryParam[] = []) =>
      classOf(() => session.execute({ sql: text, params, limits: LIMITS }, call()));

    expect(await run("selecciona todo")).toBe("syntax");
    expect(await run('select * from "tienda"."no_existe"')).toBe("syntax");
    expect(await run(`${CUSTOMERS} where "no_existe" = $1`)).toBe("syntax");
    expect(await run(`${CUSTOMERS} where "region" = $1`)).toBe("syntax");
    const one: QueryParam = { name: "p1", type: "integer", value: 1 };
    // Un parámetro que dice ser entero no se compara con una columna de texto.
    expect(await run(`${CUSTOMERS} where "region" = CAST($1 AS bigint)`, [one])).toBe("syntax");
    expect(await run(`${CUSTOMERS} where "region" = CAST($1 AS entero)`, [one])).toBe("syntax");
    // Ni un texto que no es un número, con una de números.
    const word: QueryParam = { name: "p1", type: "text", value: "muchas" };
    expect(await run(`${CUSTOMERS} where "compras" = $1`, [word])).toBe("syntax");
    // Dos sentencias seguidas no son una consulta, con espacio o con salto de línea.
    expect(await run(`${CUSTOMERS} ${CUSTOMERS}`)).toBe("syntax");
    expect(await run(`${CUSTOMERS}\n${CUSTOMERS}`)).toBe("syntax");
    expect(await run(`${CUSTOMERS}; ${CUSTOMERS}`)).toBe("syntax");
    expect(await run('delete from "tienda"."clientes"')).toBe("permission");
    expect(await run('drop table "tienda"."clientes"')).toBe("permission");
    await session.close();
  });

  it("recibe los valores como texto: el tipo sale de la columna o de la marca", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const count = async (text: string, params: readonly QueryParam[] = []) => {
      const cursor = await session.execute({ sql: text, params, limits: LIMITS }, call());
      return (await readAll(cursor)).rows.length;
    };
    const integer = (name: string, value: number): QueryParam => ({ name, type: "integer", value });
    const nine = integer("p1", 9);
    const ten = integer("p2", 10);
    // Una marca sola toma el tipo de la columna con que se compara.
    expect(await count(`${CUSTOMERS} where "compras" = $1`, [integer("p1", 12)])).toBe(1);
    // Sin columna al lado no tiene de dónde sacarlo: 9 y 10 se comparan como textos.
    expect(await count(`${CUSTOMERS} where $1 < $2`, [nine, ten])).toBe(0);
    // Con su tipo en la marca, como números.
    const typed = `${CUSTOMERS} where CAST($1 AS bigint) < CAST($2 AS bigint)`;
    expect(await count(typed, [nine, ten])).toBe(5);
    expect(await count(typed, [integer("p1", 10), integer("p2", 9)])).toBe(0);
    // Un texto escrito en la consulta repite la comilla; la barra invertida es un carácter más.
    expect(await count(`${CUSTOMERS} where "nombre" = 'O''Brien; --'`)).toBe(1);
    expect(await count(`${CUSTOMERS} where "nombre" = 'O\\''Brien; --'`)).toBe(0);
    await session.close();
  });

  it("una credencial que no puede leer recibe un error de permiso", async () => {
    const { source, sql, context } = setup();
    const session = await sql.open(configOf({ user: "sin-permiso" }), context);
    expect(
      await classOf(() => session.execute({ sql: CUSTOMERS, params: [], limits: LIMITS }, call())),
    ).toBe("permission");
    expect(source.activity.queries).toBe(0);
    await session.close();
  });

  it("entrega por lotes del tamaño pedido y deja de producir al llegar al límite", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const run = async (limits: Partial<ExecutionLimits>) =>
      (
        await readAll(
          await session.execute(
            { sql: CUSTOMERS, params: [], limits: { ...LIMITS, ...limits } },
            call(),
          ),
        )
      ).batches;

    expect(await run({ maxBatchRows: 2 })).toEqual([2, 2, 1]);
    expect(await run({ maxBatchRows: 5 })).toEqual([5]);
    expect(await run({ maxBatchRows: 2, maxRows: 3 })).toEqual([2, 1]);
    expect(await run({ maxRows: 1 })).toEqual([1]);
    // Un tope de 0 filas no es un límite: el contrato lo rechaza antes de llegar al conector
    // (ADR 0106), así que el conector nunca lo ve.
    await expect(run({ maxRows: 0 })).rejects.toMatchObject({
      code: "internal",
      details: {
        reason: "invalid_limits",
        problems: [{ limit: "maxRows", problem: "not_positive" }],
      },
    });
    await session.close();
  });

  it("informa cuánto leyó la fuente", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const cursor = await session.execute({ sql: CUSTOMERS, params: [], limits: LIMITS }, call());
    expect(cursor.stats()).toEqual({ bytesRead: 0 });
    await cursor.next();
    expect(cursor.stats().bytesRead).toBeGreaterThan(0);
    await cursor.close();
    await session.close();
  });

  it("no ejecuta lo que leería más que el tope de la fuente", async () => {
    const { source, sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const run = (maxBytesRead: number) =>
      classOf(async () => {
        const limits = { ...LIMITS, maxBytesRead };
        await readAll(await session.execute({ sql: CUSTOMERS, params: [], limits }, call()));
      });
    expect(await run(10)).toBe("limit_exceeded");
    expect(source.activity.queries).toBe(0);
    expect(await run(1_000_000)).toBe("no falló");
    expect(source.activity.queries).toBe(1);
    await session.close();
  });
});

describe("cancelar", () => {
  it("corta la lectura pendiente y detiene el trabajo en la fuente", async () => {
    const { source, sql, context } = setup({ batchDelayMs: 20 });
    const session = await sql.open(configOf(), context);
    const controller = new AbortController();
    const cursor = await session.execute(
      { sql: CUSTOMERS, params: [], limits: { ...LIMITS, maxBatchRows: 1 } },
      call(controller.signal),
    );
    expect(await cursor.next()).toEqual([["Ana Rojas", "norte", 12]]);

    const pending = cursor.next();
    const reason = new Error("la persona canceló");
    controller.abort(reason);
    // Falla con el motivo de quien canceló, no con un error de la fuente.
    await expect(pending).rejects.toBe(reason);
    expect(source.activity.cancelled).toBe(1);

    await cursor.close();
    await session.close();
    expect(source.activity.cancelled).toBe(1);
    expect(source.activity.openSessions).toBe(0);
  });

  it("un llamado que ya llega cancelado no lee nada", async () => {
    const { source, sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const controller = new AbortController();
    controller.abort();
    const cursor = await session.execute(
      { sql: CUSTOMERS, params: [], limits: LIMITS },
      call(controller.signal),
    );
    await expect(cursor.next()).rejects.toBe(controller.signal.reason);
    expect(source.activity.cancelled).toBe(1);
    await cursor.close();
    await session.close();
  });

  it("dejar de leer sin cancelar no cuenta como cancelación", async () => {
    const { source, sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const cursor = await session.execute(
      { sql: CUSTOMERS, params: [], limits: { ...LIMITS, maxBatchRows: 1 } },
      call(),
    );
    await cursor.next();
    await cursor.close();
    expect(await cursor.next()).toBeNull();
    expect(source.activity.cancelled).toBe(0);
    await session.close();
  });
});

describe("estimar", () => {
  it("dice cuánto costaría la consulta sin ejecutarla", async () => {
    const { source, sql, context } = setup();
    const session = await sql.open(configOf(), context);
    const estimate = await session.estimate(
      {
        sql: `${CUSTOMERS} where "region" = $1`,
        params: [{ name: "p1", type: "text", value: "norte" }],
      },
      call(),
    );
    // Esta fuente lee la tabla entera para filtrar: eso es lo que cuesta.
    expect(estimate.rows).toBe(5);
    expect(estimate.bytesRead).toBeGreaterThan(0);
    expect(source.activity.queries).toBe(0);
    expect(await classOf(() => session.estimate({ sql: "selecciona", params: [] }, call()))).toBe(
      "syntax",
    );
    await session.close();
  });
});

describe("trabajos que se recogen después", () => {
  const request = { sql: CUSTOMERS, params: [], limits: LIMITS };

  it("se lanza en una sesión y se recoge en otra, con un comprobante que se puede guardar", async () => {
    const { sql, context } = setup({ checksUntilDone: 2 });
    const first = await sql.open(configOf(), context);
    const ticket = await first.start(request, call());
    await first.close();

    // El comprobante es un dato llano: se guarda y se lee de vuelta sin perder nada.
    const stored = JSON.parse(JSON.stringify(ticket));
    expect(stored).toEqual(ticket);
    expect(JSON.stringify(stored)).not.toContain(SAMPLE_PASSWORD);

    const second = await sql.open(configOf(), context);
    expect(await second.check(stored, call())).toBe("running");
    expect(await classOf(() => second.collect(stored, { limits: LIMITS }, call()))).toBe(
      "unavailable",
    );
    expect(await second.check(stored, call())).toBe("running");
    expect(await second.check(stored, call())).toBe("done");
    const { rows } = await readAll(await second.collect(stored, { limits: LIMITS }, call()));
    expect(rows).toHaveLength(5);
    // Detener uno que ya terminó no es un error.
    await second.stop(stored, call());
    await second.close();
  });

  it("detener un trabajo que corre lo detiene en la fuente", async () => {
    const { source, sql, context } = setup({ checksUntilDone: 5 });
    const session = await sql.open(configOf(), context);
    const ticket = await session.start(request, call());
    expect(await session.check(ticket, call())).toBe("running");
    await session.stop(ticket, call());
    await session.stop(ticket, call());
    expect(source.activity.cancelled).toBe(1);
    expect(await classOf(() => session.check(ticket, call()))).toBe("unavailable");
    expect(await classOf(() => session.collect(ticket, { limits: LIMITS }, call()))).toBe(
      "unavailable",
    );
    await session.close();
  });

  it("un comprobante solo sirve a la credencial que lanzó el trabajo", async () => {
    const { sql, context } = setup();
    const mine = await sql.open(configOf(), context);
    const ticket = await mine.start(request, call());
    const other = await sql.open(configOf({ user: "editora" }), context);
    expect(await classOf(() => other.check(ticket, call()))).toBe("permission");
    expect(await classOf(() => other.collect(ticket, { limits: LIMITS }, call()))).toBe(
      "permission",
    );
    expect(await classOf(() => other.stop(ticket, call()))).toBe("permission");
    await mine.close();
    await other.close();
  });

  it("un comprobante que la fuente no conoce no rompe nada", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    for (const ticket of [null, "job-1", 7, [], {}, { job: "job-99" }, { job: 1 }]) {
      expect(await classOf(() => session.check(ticket, call()))).toBe("unavailable");
    }
    await session.close();
  });

  it("lanzar una consulta inválida falla de inmediato, con su clase", async () => {
    const { sql, context } = setup();
    const session = await sql.open(configOf(), context);
    expect(await classOf(() => session.start({ ...request, sql: "selecciona" }, call()))).toBe(
      "syntax",
    );
    await session.close();
  });
});

describe("leer un recurso del catálogo", () => {
  const options = { separator: "comma" } as const;

  it("entrega las filas del recurso, en la forma única de cada tipo", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const cursor = await session.read(
      { resource: ["tienda", "pedidos"], options, limits: LIMITS },
      call(),
    );
    expect(cursor.columns).toEqual(SAMPLE_ORDERS.columns);
    const { rows: read } = await readAll(cursor);
    expect(read).toHaveLength(3);
    expect(read[1]?.[0]).toBe("9007199254740993");
    await session.close();
  });

  it("respeta las opciones del recurso y los límites, el que sea menor", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const count = async (firstRows: number | undefined, maxRows: number) => {
      const cursor = await session.read(
        {
          resource: ["tienda", "clientes"],
          options: firstRows === undefined ? options : { ...options, firstRows },
          limits: { ...LIMITS, maxRows },
        },
        call(),
      );
      return (await readAll(cursor)).rows.length;
    };
    expect(await count(undefined, 1000)).toBe(5);
    expect(await count(2, 1000)).toBe(2);
    expect(await count(4, 3)).toBe(3);
    await session.close();
  });

  it("entrega una columna con el tipo que una persona corrigió", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const cursor = await session.read(
      {
        resource: ["tienda", "clientes"],
        options,
        typeOverrides: { compras: "text", nombre: "text" },
        limits: LIMITS,
      },
      call(),
    );
    expect(cursor.columns.map((column) => column.type)).toEqual(["text", "text", "text"]);
    const { rows: read } = await readAll(cursor);
    expect(read[0]).toEqual(["Ana Rojas", "norte", "12"]);
    await session.close();
  });

  it("si no puede entregar el tipo pedido, es un problema de configuración", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const read = (request: Parameters<typeof session.read>[0]) =>
      classOf(() => session.read(request, call()));

    expect(
      await read({
        resource: ["tienda", "clientes"],
        options,
        typeOverrides: { nombre: "integer" },
        limits: LIMITS,
      }),
    ).toBe("configuration");
    expect(await read({ resource: ["tienda", "no_existe"], options, limits: LIMITS })).toBe(
      "configuration",
    );
    expect(await read({ options, limits: LIMITS })).toBe("configuration");
    await session.close();
  });

  it("una credencial que no puede leer recibe un error de permiso", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf({ user: "sin-permiso" }), context);
    expect(
      await classOf(() =>
        session.read({ resource: ["tienda", "clientes"], options, limits: LIMITS }, call()),
      ),
    ).toBe("permission");
    await session.close();
  });

  it("se puede cancelar igual que una consulta", async () => {
    const { source, rows, context } = setup({ batchDelayMs: 20 });
    const session = await rows.open(configOf(), context);
    const controller = new AbortController();
    const cursor = await session.read(
      { resource: ["tienda", "clientes"], options, limits: { ...LIMITS, maxBatchRows: 1 } },
      call(controller.signal),
    );
    await cursor.next();
    const pending = cursor.next();
    controller.abort();
    await expect(pending).rejects.toBe(controller.signal.reason);
    expect(source.activity.cancelled).toBe(1);
    await cursor.close();
    await session.close();
  });
});

describe("leer un contenido que subió una persona", () => {
  const CONTENT = "nombre;ciudad;visitas;socio\nRosa Díaz;Puerto Azul;4;true\nTomás Ñu;;12;false\n";
  const semicolon = { separator: "semicolon" } as const;

  it("sin corregir nada, toda columna es texto y una celda vacía es nula", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const cursor = await session.read(
      { options: semicolon, upload: uploadOf("visitas.csv", CONTENT), limits: LIMITS },
      call(),
    );
    expect(cursor.columns).toEqual([
      { name: "nombre", type: "text" },
      { name: "ciudad", type: "text" },
      { name: "visitas", type: "text" },
      { name: "socio", type: "text" },
    ]);
    expect((await readAll(cursor)).rows).toEqual([
      ["Rosa Díaz", "Puerto Azul", "4", "true"],
      ["Tomás Ñu", null, "12", "false"],
    ]);
    await session.close();
  });

  it("entrega las columnas corregidas con su tipo", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const cursor = await session.read(
      {
        options: semicolon,
        typeOverrides: { visitas: "integer", socio: "boolean" },
        upload: uploadOf("visitas.csv", CONTENT),
        limits: LIMITS,
      },
      call(),
    );
    expect(cursor.columns.map((column) => column.type)).toEqual([
      "text",
      "text",
      "integer",
      "boolean",
    ]);
    expect((await readAll(cursor)).rows).toEqual([
      ["Rosa Díaz", "Puerto Azul", 4, true],
      ["Tomás Ñu", null, 12, false],
    ]);
    await session.close();
  });

  it("respeta los límites y el tamaño de lote", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const content = `n\n${Array.from({ length: 7 }, (_, index) => index + 1).join("\n")}\n`;
    const batches = async (limits: Partial<ExecutionLimits>, firstRows?: number) => {
      const cursor = await session.read(
        {
          options:
            firstRows === undefined ? { separator: "comma" } : { separator: "comma", firstRows },
          upload: uploadOf("n.csv", content),
          limits: { ...LIMITS, ...limits },
        },
        call(),
      );
      return (await readAll(cursor)).batches;
    };
    expect(await batches({ maxBatchRows: 3 })).toEqual([3, 3, 1]);
    expect(await batches({ maxBatchRows: 3, maxRows: 4 })).toEqual([3, 1]);
    expect(await batches({ maxBatchRows: 3 }, 2)).toEqual([2]);
    await session.close();
  });

  it("si el contenido no permite el tipo pedido, nombra la columna y nunca el valor", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const content = "nombre;visitas\nRosa;muchas-9b2c\n";
    const failure = await session
      .read(
        {
          options: semicolon,
          typeOverrides: { visitas: "integer" },
          upload: uploadOf("visitas.csv", content),
          limits: LIMITS,
        },
        call(),
      )
      .catch((error: unknown) => error);
    expect(sourceErrorClass(failure)).toBe("configuration");
    // El mensaje fijo no nombra nada de la fuente; el original nombra la columna.
    expect(toSourceErrorData(failure)).toEqual({
      errorClass: "configuration",
      message: "A column cannot be read as the requested type",
      sourceMessage: 'column "visitas" cannot be read as integer',
    });
    expect(JSON.stringify([failure, toSourceErrorData(failure)])).not.toContain("muchas-9b2c");
    await session.close();
  });

  it("un contenido vacío o que no es texto es un problema de configuración", async () => {
    const { rows, context } = setup();
    const session = await rows.open(configOf(), context);
    const read = (upload: UploadedContent) =>
      classOf(() => session.read({ options: semicolon, upload, limits: LIMITS }, call()));
    expect(await read(uploadOf("vacio.csv", ""))).toBe("configuration");
    expect(await read(uploadOf("roto.csv", new Uint8Array([0x61, 0xff, 0xfe, 0x62])))).toBe(
      "configuration",
    );
    await session.close();
  });
});

describe("secretos", () => {
  it("la contraseña no aparece en ningún diagnóstico, error ni línea del registro", async () => {
    const { sql, rows, context } = setup();
    const said: unknown[] = [];
    const keep = async (run: () => Promise<unknown>) => {
      try {
        said.push(await run());
      } catch (error) {
        const failure = error as { message?: unknown; details?: unknown; cause?: unknown };
        said.push([failure.message, failure.details, String(failure.cause)]);
        said.push(toSourceErrorData(error));
      }
    };

    for (const connector of [sql, rows]) {
      await keep(() => connector.test(configOf(), context));
      await keep(() => connector.test(configOf({ user: "nadie" }), context));
      await keep(() => connector.test(configOf({ host: "no-existe.ejemplo.test" }), context));
      await keep(() => connector.test(configOf({ port: 7001 }), context));
      await keep(() => connector.test(configOf({ user: "sin-permiso" }), context));
      await keep(() => connector.open(configOf({ user: "nadie" }), context));
      await keep(() => connector.open(configOf({ port: 7001 }), context));
    }
    const session = await sql.open(configOf(), context);
    await keep(() => session.execute({ sql: "selecciona", params: [], limits: LIMITS }, call()));
    await keep(() => session.execute({ sql: "delete from x", params: [], limits: LIMITS }, call()));
    await keep(() => session.introspect({ maxResources: 10 }, call()));
    await keep(() => session.start({ sql: CUSTOMERS, params: [], limits: LIMITS }, call()));
    await session.close();

    expect(said.length).toBeGreaterThan(10);
    expect(JSON.stringify(said)).not.toContain(SAMPLE_PASSWORD);
    expect(JSON.stringify(context.logged)).not.toContain(SAMPLE_PASSWORD);
    expect(JSON.stringify(context.endpoints)).not.toContain(SAMPLE_PASSWORD);
  });
});
