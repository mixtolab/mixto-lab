/**
 * Lo que la suite de conformidad no mira: el tope de bytes antes de ejecutar (la condición de la
 * tarea), la barrera de solo lectura, cortar un trabajo, el reintento de la ficha de acceso y que
 * ningún secreto, tampoco los que la suite no ve (el cuerpo de la llave, el pedido firmado y la
 * ficha de acceso), salga en un error, un registro o un comprobante.
 */

import { setTimeout as pause } from "node:timers/promises";
import {
  type AnyConnector,
  type ConnectorContext,
  type ConnectorNetwork,
  type ConnectorSession,
  type ExecutionLimits,
  type QueryParam,
  type ResultCursor,
  SourceError,
  sourceErrorClass,
} from "@mixto/connectors";
import { conformanceFixture } from "@mixto/connectors/conformance";
import { createTestContext, leaksIn, textsIn } from "@mixto/connectors/testing";
import { executeQuery, type QueryLimits } from "@mixto/query";
import { afterEach, describe, expect, it } from "vitest";
import { createBigQueryConnector, WRITE_CHECK_MAX_TABLES } from "./connector";
import { BIGQUERY_MANIFEST } from "./manifest";
import {
  extraTableName,
  inProcessTransport,
  PARTIAL_WRITER_TABLE,
  SIMULATED_DATASET,
  type Simulation,
  type SimulationOptions,
  startSimulation,
  type TransportFactory,
} from "./testing";

const connector: AnyConnector = createBigQueryConnector();
const WIDE: ExecutionLimits = { maxRows: 100_000, maxBatchRows: 1000, timeoutMs: 60_000 };
const started: Simulation[] = [];

async function simulate(options: SimulationOptions = {}): Promise<Simulation> {
  const simulation = await startSimulation(conformanceFixture(), options);
  started.push(simulation);
  return simulation;
}

afterEach(async () => {
  for (const simulation of started.splice(0)) await simulation.stop();
});

function contextOf(simulation: Simulation, signal?: AbortSignal): ConnectorContext {
  return {
    ...createTestContext(),
    signal: signal ?? new AbortController().signal,
    network: simulation.network,
  };
}

/** La sesión con todos los métodos que declara el manifiesto, para llamarlos sin dudar. */
type FullSession = Required<ConnectorSession>;

function full(session: ConnectorSession): FullSession {
  for (const name of [
    "introspect",
    "estimate",
    "execute",
    "start",
    "check",
    "collect",
    "stop",
    "close",
  ]) {
    if (typeof Reflect.get(session, name) !== "function") throw new Error(`missing ${name}`);
  }
  return session as FullSession;
}

async function open(simulation: Simulation, config = simulation.config): Promise<FullSession> {
  return full(await connector.open(config, contextOf(simulation)));
}

const largo = `SELECT * FROM \`${SIMULATED_DATASET}\`.\`largo\``;

async function rowsOf(cursor: ResultCursor): Promise<number> {
  let total = 0;
  try {
    for (let batch = await cursor.next(); batch !== null; batch = await cursor.next()) {
      total += batch.length;
    }
  } finally {
    await cursor.close();
  }
  return total;
}

async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return null;
}

const call = (signal: AbortSignal = new AbortController().signal) => ({ signal });

/**
 * Una red que entrega a la fuente el pedido que lanza un trabajo, pero no devuelve su respuesta
 * hasta que se cancela: el trabajo existe y el conector todavía no lo sabe. Con `failCuts`, la
 * fuente contesta con una falla a todo pedido de corte.
 */
function holdingInserts(
  onHeld: () => void,
  options: { failCuts?: boolean } = {},
): TransportFactory {
  return async (source) => {
    const inner = await inProcessTransport(source);
    const network: ConnectorNetwork = {
      endpoint: (target) => inner.network.endpoint(target),
      async fetch(url, init) {
        const address = new URL(String(url));
        if (options.failCuts && address.pathname.endsWith("/cancel")) {
          return new Response(JSON.stringify({ error: { code: 503, message: "no ahora" } }), {
            status: 503,
          });
        }
        const body = typeof init?.body === "string" ? init.body : "";
        const launches =
          init?.method === "POST" && address.pathname.endsWith("/jobs") && !body.includes("dryRun");
        const response = await inner.network.fetch(url, init);
        if (!launches) return response;
        onHeld();
        const signal = init?.signal;
        return new Promise<Response>((_, reject) => {
          if (!signal) return;
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    };
    return { ...inner, network };
  };
}

describe("el tope de bytes se rechaza antes de ejecutar", () => {
  const limits: QueryLimits = {
    maxRows: 1000,
    timeoutMs: 30_000,
    maxResultBytes: 5_000_000,
    maxBytesRead: 1_000_000,
  };

  it("una consulta que leería más que el tope no llega a ejecutarse", async () => {
    const simulation = await simulate({ scanBytes: { largo: 50_000_000 } });
    const session = await open(simulation);
    const error = await thrown(() =>
      executeQuery({
        session,
        capabilities: BIGQUERY_MANIFEST.capabilities,
        query: { sql: largo, params: [] },
        limits,
        access: null,
      }),
    );
    expect(sourceErrorClass(error)).toBe("limit_exceeded");
    expect(error).toMatchObject({
      details: { errorClass: "limit_exceeded", limit: "bytes_read", max: 1_000_000 },
    });
    // Se ensayó (no cuesta nada) y nunca se lanzó un trabajo de verdad.
    expect(simulation.source.stats.dryRuns).toBeGreaterThanOrEqual(1);
    expect(simulation.source.stats.jobsStarted).toBe(0);
    await session.close();
  });

  it("la misma consulta con el tope por encima sí corre", async () => {
    const simulation = await simulate({ scanBytes: { largo: 50_000_000 } });
    const session = await open(simulation);
    const result = await executeQuery({
      session,
      capabilities: BIGQUERY_MANIFEST.capabilities,
      query: { sql: largo, params: [] },
      limits: { ...limits, maxBytesRead: 100_000_000 },
      access: null,
    });
    expect(result.rows).toHaveLength(250);
    expect(result.stats.estimatedBytesRead).toBe(50_000_000);
    expect(result.stats.bytesRead).toBe(50_000_000);
    expect(simulation.source.stats.jobsStarted).toBe(1);
    await session.close();
  });

  it("execute y start, sin el motor, tampoco lanzan un trabajo que el ensayo dice que se pasa", async () => {
    const simulation = await simulate({ scanBytes: { largo: 50_000_000 } });
    const session = await open(simulation);
    const tight: ExecutionLimits = { ...WIDE, maxBytesRead: 1_000_000 };
    const viaExecute = await thrown(() =>
      session.execute({ sql: largo, params: [], limits: tight }, call()),
    );
    const viaStart = await thrown(() =>
      session.start({ sql: largo, params: [], limits: tight }, call()),
    );
    expect(sourceErrorClass(viaExecute)).toBe("limit_exceeded");
    expect(sourceErrorClass(viaStart)).toBe("limit_exceeded");
    expect(simulation.source.stats.dryRuns).toBe(2);
    expect(simulation.source.stats.jobsStarted).toBe(0);
    await session.close();
  });

  it("si el ensayo se queda corto, el tope viaja a la fuente, que rechaza por su cuenta", async () => {
    // Una tabla cuyo ensayo dice cero bytes (como una tabla externa) y que lee 50 MB.
    const simulation = await simulate({
      scanBytes: { largo: 50_000_000 },
      dryRunBytes: { largo: 0 },
    });
    const session = await open(simulation);
    const tight: ExecutionLimits = { ...WIDE, maxBytesRead: 1_000_000 };
    const viaExecute = await thrown(() =>
      session.execute({ sql: largo, params: [], limits: tight }, call()),
    );
    expect(sourceErrorClass(viaExecute)).toBe("limit_exceeded");
    const ticket = await session.start({ sql: largo, params: [], limits: tight }, call());
    const viaCheck = await thrown(async () => {
      for (let tries = 0; tries < 50; tries += 1) {
        if ((await session.check(ticket, call())) === "done") return;
      }
    });
    expect(sourceErrorClass(viaCheck)).toBe("limit_exceeded");
    // Los dos trabajos se lanzaron y la fuente los rechazó por el tope que les llegó.
    expect(simulation.source.stats.jobsStarted).toBe(2);
    await session.close();
  });

  it("una estimación dice los bytes sin lanzar ningún trabajo", async () => {
    const simulation = await simulate({ scanBytes: { largo: 12_345 } });
    const session = await open(simulation);
    expect(await session.estimate({ sql: largo, params: [] }, call())).toEqual({
      bytesRead: 12_345,
    });
    expect(simulation.source.stats.jobsStarted).toBe(0);
    await session.close();
  });
});

describe("solo lectura", () => {
  const deleteAll = `DELETE FROM \`${SIMULATED_DATASET}\`.\`largo\` WHERE id = 1`;

  it("una escritura se rechaza antes de lanzarse, también con una cuenta que puede escribir", async () => {
    const simulation = await simulate();
    const session = await open(simulation, simulation.writer);
    const viaExecute = await thrown(() =>
      session.execute({ sql: deleteAll, params: [], limits: WIDE }, call()),
    );
    const viaStart = await thrown(() =>
      session.start({ sql: deleteAll, params: [], limits: WIDE }, call()),
    );
    expect(sourceErrorClass(viaExecute)).toBe("permission");
    expect(sourceErrorClass(viaStart)).toBe("permission");
    expect(simulation.source.stats.jobsStarted).toBe(0);
    expect(simulation.source.stats.rowsDeleted).toBe(0);
    expect(simulation.source.rowsOf(SIMULATED_DATASET, "largo")).toHaveLength(250);
    await session.close();
  });

  it("falla cerrada: nada que la fuente no diga que es exactamente un SELECT se lanza", async () => {
    // La consulta es la misma lectura de siempre; lo que cambia es lo que la fuente dice que es.
    const told: (string | null)[] = [
      "SCRIPT",
      "CALL",
      "CREATE_TABLE_AS_SELECT",
      "CREATE_TABLE",
      "INSERT",
      "MERGE",
      "UPDATE",
      "EXPORT_DATA",
      "select",
      " SELECT",
      "",
      null,
    ];
    // Una sola fuente (generar las llaves es lo lento) que dice, en cada vuelta, otra cosa.
    let current: string | null = null;
    const simulation = await simulate({ statementTypeOf: () => current });
    const session = await open(simulation, simulation.writer);
    for (const statementType of told) {
      current = statementType;
      const viaExecute = await thrown(() =>
        session.execute({ sql: largo, params: [], limits: WIDE }, call()),
      );
      const viaStart = await thrown(() =>
        session.start({ sql: largo, params: [], limits: WIDE }, call()),
      );
      expect(sourceErrorClass(viaExecute), String(statementType)).toBe("permission");
      expect(sourceErrorClass(viaStart), String(statementType)).toBe("permission");
    }
    expect(simulation.source.stats.dryRuns).toBe(told.length * 2);
    expect(simulation.source.stats.jobsStarted).toBe(0);
    await session.close();
  });

  it("un guion que trae un borrado se rechaza entero, también con una cuenta que escribe", async () => {
    const simulation = await simulate();
    const session = await open(simulation, simulation.writer);
    const script = `SELECT 1; ${deleteAll}`;
    const error = await thrown(() =>
      session.execute({ sql: script, params: [], limits: WIDE }, call()),
    );
    expect(sourceErrorClass(error)).toBe("permission");
    expect(simulation.source.stats.jobsStarted).toBe(0);
    expect(simulation.source.rowsOf(SIMULATED_DATASET, "largo")).toHaveLength(250);
    await session.close();
  });

  it("la barrera se declara como sesión de solo lectura: quien clasifica es la fuente", () => {
    // Desde el ADR 0066 la capacidad promete el efecto, y vale que la fuente clasifique cada
    // sentencia antes de ejecutarla. Lo que no vale es un filtro del conector que lea el texto.
    expect(BIGQUERY_MANIFEST.capabilities as readonly string[]).toContain("read_only_session");
  });
});

describe("si la credencial puede escribir", () => {
  // Con tiempo de sobra para la revisión: lo que estas pruebas miran es qué pregunta y qué
  // responde, y eso no puede depender de cuánto tarde la máquina. El tope de tiempo tiene sus
  // propias pruebas, más abajo.
  const connector: AnyConnector = createBigQueryConnector({ writeCheckMaxMs: 10 * 60_000 });
  const writeAccessOf = async (simulation: Simulation, config = simulation.config) => {
    const report = await connector.test(config, contextOf(simulation));
    expect(report.ok).toBe(true);
    return report.writeAccess;
  };

  it("avisa cuando puede escribir en todo, y dice que no encontró nada cuando solo lee", async () => {
    const simulation = await simulate();
    expect(await writeAccessOf(simulation, simulation.writer)).toBe("detected");
    expect(await writeAccessOf(simulation)).toBe("not_detected");
  });

  it("una cuenta que escribe solo en una tabla que no es la primera no sale como que no puede", async () => {
    // El hallazgo: mirando solo la primera tabla, esta cuenta salía `not_detected`.
    const simulation = await simulate();
    const first = simulation.source.requests.length;
    expect(await writeAccessOf(simulation, simulation.partialWriter)).toBe("detected");
    // La primera tabla que lista la fuente no es la suya.
    const asked = simulation.source.requests
      .slice(first)
      .filter((request) => request.includes("testIamPermissions"));
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0]).not.toContain(PARTIAL_WRITER_TABLE);
  });

  it("mira todas las tablas antes de decir que no encontró nada, en todos los conjuntos", async () => {
    const simulation = await simulate({ extraTables: 30 });
    const before = simulation.source.stats.permissionChecks;
    expect(await writeAccessOf(simulation)).toBe("not_detected");
    // Las tres tablas de la suite, la lenta y las treinta de más, del otro conjunto de datos.
    expect(simulation.source.stats.permissionChecks - before).toBe(34);
  });

  it("encuentra la única tabla en que puede escribir, aunque sea la última de otro conjunto", async () => {
    const last = extraTableName(249);
    const simulation = await simulate({ extraTables: 250, partialWrites: [last] });
    expect(await writeAccessOf(simulation, simulation.partialWriter)).toBe("detected");
    expect(await writeAccessOf(simulation)).toBe("not_detected");
  });

  it("deja de preguntar apenas encuentra una tabla en que puede escribir", async () => {
    const simulation = await simulate({ extraTables: 250 });
    const before = simulation.source.stats.permissionChecks;
    expect(await writeAccessOf(simulation, simulation.writer)).toBe("detected");
    // Pregunta de a ocho: le basta la primera tanda.
    expect(simulation.source.stats.permissionChecks - before).toBe(8);
  });

  it("con más tablas que el tope no dice que no puede: dice que no se sabe", async () => {
    // Lo que el arreglo supone que no pasa (que alcanza a mirarlas todas), provocado.
    const beyond = extraTableName(WRITE_CHECK_MAX_TABLES + 5);
    const simulation = await simulate({
      extraTables: WRITE_CHECK_MAX_TABLES + 10,
      partialWrites: [beyond],
    });
    const before = simulation.source.stats.permissionChecks;
    // Escribe en una tabla que queda después del tope: no se alcanzó a mirar.
    expect(await writeAccessOf(simulation, simulation.partialWriter)).toBe("unknown");
    expect(simulation.source.stats.permissionChecks - before).toBe(WRITE_CHECK_MAX_TABLES);
    // Y una cuenta de solo lectura tampoco recibe una revisión a medias como completa.
    expect(await writeAccessOf(simulation)).toBe("unknown");
    // Si la tabla está antes del tope, se encuentra igual.
    const within = await simulate({
      extraTables: WRITE_CHECK_MAX_TABLES + 10,
      partialWrites: [extraTableName(100)],
    });
    expect(await writeAccessOf(within, within.partialWriter)).toBe("detected");
  }, 60_000);

  it("justo en el tope la revisión es completa", async () => {
    // Cuatro tablas de la suite más las de más: quinientas en total.
    const simulation = await simulate({ extraTables: WRITE_CHECK_MAX_TABLES - 4 });
    expect(await writeAccessOf(simulation)).toBe("not_detected");
    const over = await simulate({ extraTables: WRITE_CHECK_MAX_TABLES - 3 });
    expect(await writeAccessOf(over)).toBe("unknown");
  }, 60_000);

  it("si la fuente no deja preguntar por una tabla, no dice que no puede", async () => {
    const simulation = await simulate({ permissionCheckDenied: ["largo"] });
    const report = await connector.test(simulation.config, contextOf(simulation));
    expect(report.ok).toBe(true);
    expect(report.writeAccess).toBe("unknown");
    // No es un paso que falló: la prueba de conexión sigue pasando.
    expect(report.steps.map((step) => `${step.step}:${step.status}`)).toContain(
      "write_check:passed",
    );
    // Pero lo que sí encuentra, lo dice.
    expect(await writeAccessOf(simulation, simulation.partialWriter)).toBe("detected");
  });

  it("sin ninguna tabla no hay a quién preguntar: queda sin saberse", async () => {
    const empty = await startSimulation({ tables: [] }, { withoutSlowTable: true });
    started.push(empty);
    const before = empty.source.stats.permissionChecks;
    // Una cuenta que puede crear tablas en un proyecto vacío no se distingue de una que no.
    expect(await writeAccessOf(empty)).toBe("unknown");
    expect(await writeAccessOf(empty, empty.writer)).toBe("unknown");
    expect(empty.source.stats.permissionChecks - before).toBe(0);
  });

  describe("la revisión tiene su propio tiempo", () => {
    /** La red de la simulación, con una espera antes de cada pedido cuya dirección calza. */
    const slowNetwork = (simulation: Simulation, slow: RegExp, ms: number): ConnectorNetwork => ({
      endpoint: (target) => simulation.network.endpoint(target),
      fetch: async (url, init) => {
        if (slow.test(String(url))) await pause(ms);
        return simulation.network.fetch(url, init);
      },
    });
    /** El conector con una revisión de permisos que dura, como mucho, esto. */
    const lasting = (writeCheckMaxMs: number): AnyConnector =>
      createBigQueryConnector({ writeCheckMaxMs });

    it("si no alcanza a preguntar por todas las tablas, dice que no se sabe y la prueba pasa", async () => {
      // 104 tablas, de a ocho, con 40 ms por pregunta: no caben en 150 ms.
      const simulation = await simulate({ extraTables: 100 });
      const before = simulation.source.stats.permissionChecks;
      const context = {
        ...contextOf(simulation),
        network: slowNetwork(simulation, /testIamPermissions/, 40),
      };
      const report = await lasting(150).test(simulation.config, context);
      // Conectar, presentarse y leer pasaron: que la revisión quede a medias no bota la prueba.
      expect(report.ok).toBe(true);
      expect(report.steps.map((step) => `${step.step}:${step.status}`)).toContain(
        "write_check:passed",
      );
      // A medias no es "no encontró nada".
      expect(report.writeAccess).toBe("unknown");
      // Y dejó de preguntar: no siguió hasta la última tabla.
      expect(simulation.source.stats.permissionChecks - before).toBeLessThan(104);
    });

    it("tampoco si lo que no termina es la lista de tablas", async () => {
      const simulation = await simulate({ extraTables: 30 });
      const before = simulation.source.stats.permissionChecks;
      const context = {
        ...contextOf(simulation),
        network: slowNetwork(simulation, /\/tables(\?|$)/, 400),
      };
      const report = await lasting(100).test(simulation.config, context);
      expect(report.ok).toBe(true);
      expect(report.writeAccess).toBe("unknown");
      expect(simulation.source.stats.permissionChecks - before).toBe(0);
    });

    it("lo que encuentra antes de que se acabe el tiempo, lo dice", async () => {
      const simulation = await simulate({ extraTables: 100 });
      const context = {
        ...contextOf(simulation),
        network: slowNetwork(simulation, /testIamPermissions/, 40),
      };
      const report = await lasting(10 * 60_000).test(simulation.writer, context);
      expect(report.writeAccess).toBe("detected");
    });

    it("con tiempo de sobra, la revisión completa sigue diciendo que no encontró nada", async () => {
      const simulation = await simulate({ extraTables: 30 });
      const report = await lasting(10 * 60_000).test(simulation.config, contextOf(simulation));
      expect(report.writeAccess).toBe("not_detected");
    });

    it("si quien pidió la prueba la corta antes, sale su motivo y no un no se sabe", async () => {
      const simulation = await simulate({ extraTables: 100 });
      const controller = new AbortController();
      const context = {
        ...contextOf(simulation, controller.signal),
        network: slowNetwork(simulation, /testIamPermissions/, 40),
      };
      setTimeout(() => controller.abort(new Error("cancelada")), 60);
      await expect(lasting(10 * 60_000).test(simulation.config, context)).rejects.toThrow(
        "cancelada",
      );
    });
  });

  it("una prueba cancelada mientras pregunta no queda como que no se sabe: se corta", async () => {
    const simulation = await simulate({ extraTables: 100 });
    const controller = new AbortController();
    const network: ConnectorNetwork = {
      endpoint: (target) => simulation.network.endpoint(target),
      fetch: (url, init) => {
        if (String(url).includes("testIamPermissions")) controller.abort(new Error("cancelada"));
        return simulation.network.fetch(url, init);
      },
    };
    const context = { ...contextOf(simulation, controller.signal), network };
    await expect(connector.test(simulation.config, context)).rejects.toThrow("cancelada");
  });
});

describe("cortar un trabajo", () => {
  it("cancelar a medio camino corta el trabajo en la fuente", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const controller = new AbortController();
    const running = session.execute(
      { sql: simulation.slowSql, params: [], limits: WIDE },
      call(controller.signal),
    );
    const outcome = thrown(() => running);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(simulation.source.running()).toBe(1);
    controller.abort(new Error("quien pidió se fue"));
    expect(String(await outcome)).toContain("quien pidió se fue");
    expect(simulation.source.running()).toBe(0);
    expect(simulation.source.stats.jobsCancelled).toBe(1);
    await session.close();
  });

  it("cancelar mientras se lanza corta el trabajo, también en una región sin ubicación en la conexión", async () => {
    // La fuente crea el trabajo, pero su respuesta no vuelve hasta que se cancela. La conexión
    // no dice la ubicación y los trabajos corren en una sola región: el corte tiene que decirla.
    let held: () => void = () => undefined;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const simulation = await simulate({
      location: "region-de-prueba1",
      transport: holdingInserts(() => held()),
    });
    const session = await open(simulation);
    const controller = new AbortController();
    const outcome = thrown(() =>
      session.execute(
        { sql: simulation.slowSql, params: [], limits: WIDE },
        call(controller.signal),
      ),
    );
    await isHeld;
    expect(simulation.source.running()).toBe(1);
    controller.abort(new Error("quien pidió se fue"));
    expect(String(await outcome)).toContain("quien pidió se fue");
    expect(simulation.source.running()).toBe(0);
    expect(simulation.source.stats.jobsCancelled).toBe(1);
    await session.close();
  });

  it("un corte que la fuente no acepta queda anotado en el registro, sin detalle", async () => {
    let held: () => void = () => undefined;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const simulation = await simulate({
      transport: holdingInserts(() => held(), { failCuts: true }),
    });
    const context = createTestContext();
    const session = full(
      await connector.open(simulation.config, { ...context, network: simulation.network }),
    );
    const controller = new AbortController();
    const outcome = thrown(() =>
      session.execute(
        { sql: simulation.slowSql, params: [], limits: WIDE },
        call(controller.signal),
      ),
    );
    await isHeld;
    controller.abort(new Error("quien pidió se fue"));
    expect(String(await outcome)).toContain("quien pidió se fue");
    const warned = context.logged.filter((line) => line.level === "warn");
    expect(warned).toHaveLength(1);
    expect(warned[0]?.fields).toMatchObject({ errorClass: "unavailable" });
    await session.close();
  });

  it("un llamado que parte cancelado no llega a la fuente", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const before = simulation.source.requests.length;
    const controller = new AbortController();
    controller.abort(new Error("ya cancelado"));
    for (const run of [
      () => session.execute({ sql: largo, params: [], limits: WIDE }, call(controller.signal)),
      () => session.start({ sql: largo, params: [], limits: WIDE }, call(controller.signal)),
      () => session.estimate({ sql: largo, params: [] }, call(controller.signal)),
      () => session.introspect({ maxResources: 10 }, call(controller.signal)),
    ]) {
      expect(String(await thrown(async () => run()))).toContain("ya cancelado");
    }
    expect(simulation.source.requests.length).toBe(before);
    await session.close();
  });

  it("detener un trabajo lanzado lo corta, y detenerlo otra vez no es un error", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const ticket = await session.start(
      { sql: simulation.slowSql, params: [], limits: WIDE },
      call(),
    );
    expect(await session.check(ticket, call())).toBe("running");
    await session.stop(ticket, call());
    await session.stop(ticket, call());
    expect(simulation.source.running()).toBe(0);
    await session.close();
  });

  it("el plazo del motor viaja a la fuente, que corta el trabajo por tiempo", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const error = await thrown(() =>
      session.execute(
        { sql: simulation.slowSql, params: [], limits: { ...WIDE, timeoutMs: 100 } },
        call(),
      ),
    );
    expect(sourceErrorClass(error)).toBe("timeout");
    await session.close();
  });

  it("un comprobante dañado o ajeno se rechaza sin llegar a la fuente", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const before = simulation.source.requests.length;
    for (const ticket of [
      null,
      "x",
      {},
      { jobId: "../../otra/ruta" },
      { jobId: "a", location: 4 },
      // Un trabajo que el producto no lanzó: sus nombres empiezan siempre con `mixto_`.
      { jobId: "trabajo_de_otra_persona" },
      { jobId: "mixto_abc", location: "US/../otra" },
    ]) {
      for (const run of [
        () => session.check(ticket, call()),
        () => session.collect(ticket, { limits: WIDE }, call()),
        () => session.stop(ticket, call()),
      ]) {
        expect(sourceErrorClass(await thrown(run))).toBe("configuration");
      }
    }
    expect(simulation.source.requests.length).toBe(before);
    await session.close();
  });
});

describe("lo que entrega", () => {
  it("el límite de filas corta el resultado y nunca antes", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const cursor = await session.execute(
      { sql: largo, params: [], limits: { ...WIDE, maxRows: 7, maxBatchRows: 3 } },
      call(),
    );
    expect(await rowsOf(cursor)).toBe(7);
    await session.close();
  });

  it("un resultado sin filas trae igual sus columnas", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const none: QueryParam = { name: "p1", type: "integer", value: 100_000 };
    const cursor = await session.execute(
      { sql: `${largo} WHERE id = ?`, params: [none], limits: WIDE },
      call(),
    );
    expect(cursor.columns.map((column) => column.name)).toEqual(["id", "etiqueta"]);
    expect(await rowsOf(cursor)).toBe(0);
    await session.close();
  });

  it("una consulta mal escrita falla en el ensayo y no crea ningún trabajo", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const error = await thrown(() =>
      session.execute({ sql: "SELEC 1", params: [], limits: WIDE }, call()),
    );
    expect(sourceErrorClass(error)).toBe("syntax");
    expect(simulation.source.stats.jobsStarted).toBe(0);
    await session.close();
  });

  it("una sesión cerrada ya no atiende", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    await session.close();
    const error = await thrown(() =>
      session.execute({ sql: largo, params: [], limits: WIDE }, call()),
    );
    expect(error).toMatchObject({ code: "internal" });
  });

  it("el catálogo lista lo que la fuente tiene, con tipos y filas", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    const catalog = await session.introspect({ maxResources: 100 }, call());
    const tipos = catalog.resources.find((resource) => resource.path[1] === "tipos");
    expect(tipos?.kind).toBe("table");
    expect(tipos?.rowCount).toBe(3);
    expect(tipos?.columns?.map((column) => column.type)).toEqual([
      "integer",
      "text",
      "integer",
      "decimal",
      "float",
      "boolean",
      "date",
      "datetime",
      "datetime",
      "time",
      "json",
      "binary",
    ]);
    await session.close();
  });
});

describe("la ficha de acceso", () => {
  it("se renueva sola cuando está por vencer", async () => {
    const simulation = await simulate({ tokenSeconds: 61 });
    const session = await open(simulation);
    expect(simulation.source.stats.tokensIssued).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await session.estimate({ sql: largo, params: [] }, call());
    expect(simulation.source.stats.tokensIssued).toBe(2);
    await session.close();
  });

  it("si la fuente la revoca, pide otra y repite el pedido una vez", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    simulation.source.revokeTokens();
    expect(await session.estimate({ sql: largo, params: [] }, call())).toMatchObject({
      bytesRead: expect.any(Number),
    });
    expect(simulation.source.stats.rejectedTokens).toBe(1);
    expect(simulation.source.stats.tokensIssued).toBe(2);
    await session.close();
  });

  it("una sola ficha sirve a varias consultas seguidas", async () => {
    const simulation = await simulate();
    const session = await open(simulation);
    for (let index = 0; index < 3; index += 1)
      await session.estimate({ sql: largo, params: [] }, call());
    expect(simulation.source.stats.tokensIssued).toBe(1);
    await session.close();
  });
});

describe("la credencial", () => {
  it("un archivo que no es una llave de cuenta falla sin repetir nada de lo escrito", async () => {
    const simulation = await simulate();
    const marker = "marca-que-no-debe-salir-9f3a";
    const files = [
      `no es json ${marker}`,
      JSON.stringify({ client_email: marker }),
      JSON.stringify({ client_email: "a@b.test", private_key: `no es una llave ${marker}` }),
      JSON.stringify([marker]),
      JSON.stringify({ type: "otra", client_email: "a@b.test", private_key: marker }),
    ];
    for (const file of files) {
      const error = await thrown(() =>
        connector.open({ ...simulation.config, credentials: file }, contextOf(simulation)),
      );
      expect(sourceErrorClass(error)).toBe("configuration");
      expect(leaksIn(error, [marker])).toEqual([]);
      const report = await connector.test(
        { ...simulation.config, credentials: file },
        contextOf(simulation),
      );
      expect(report.steps.map((step) => [step.step, step.status])).toEqual([
        ["authenticate", "failed"],
      ]);
      expect(leaksIn(report, [marker])).toEqual([]);
    }
  });

  it("sin proyecto en la conexión usa el del archivo; sin ninguno, falla", async () => {
    const simulation = await simulate();
    const { projectId: _omitted, ...rest } = simulation.config;
    const session = full(await connector.open(rest, contextOf(simulation)));
    expect(await session.estimate({ sql: largo, params: [] }, call())).toBeDefined();
    await session.close();
    const parsed = JSON.parse(String(simulation.config.credentials)) as Record<string, unknown>;
    delete parsed.project_id;
    const error = await thrown(() =>
      connector.open({ ...rest, credentials: JSON.stringify(parsed) }, contextOf(simulation)),
    );
    expect(sourceErrorClass(error)).toBe("configuration");
  });

  it("una dirección mal escrita se informa como paso fallido y no se lanza", async () => {
    const simulation = await simulate();
    for (const apiUrl of ["no es una dirección", "ftp://x.test", "https://usuario:clave@x.test"]) {
      const report = await connector.test({ ...simulation.config, apiUrl }, contextOf(simulation));
      expect(report.steps[0]).toMatchObject({ step: "resolve", status: "failed" });
    }
  });
});

describe("ningún secreto sale", () => {
  /** Una red que anota lo que sale (la ficha, el pedido firmado), para buscarlo después. */
  function recording(seen: string[]): TransportFactory {
    return async (source) => {
      const inner = await inProcessTransport(source);
      const network: ConnectorNetwork = {
        endpoint: (target) => inner.network.endpoint(target),
        fetch(url, init) {
          const authorization = new Headers(init?.headers).get("authorization");
          if (authorization?.startsWith("Bearer ")) seen.push(authorization.slice(7));
          const assertion = new URLSearchParams(String(init?.body ?? "")).get("assertion");
          if (assertion) seen.push(assertion);
          return inner.network.fetch(url, init);
        },
      };
      return { ...inner, network };
    };
  }

  it("ni el cuerpo de la llave, ni el pedido firmado, ni la ficha, en errores, registros o comprobantes", async () => {
    const seen: string[] = [];
    const simulation = await simulate({ transport: recording(seen) });
    const context = createTestContext();
    const withNetwork: ConnectorContext = { ...context, network: simulation.network };
    const outputs: unknown[] = [];
    const errors: unknown[] = [];
    const keep = async (run: () => Promise<unknown>) => {
      try {
        outputs.push(await run());
      } catch (error) {
        errors.push(error);
      }
    };

    const session = full(await connector.open(simulation.config, withNetwork));
    await keep(() => session.estimate({ sql: largo, params: [] }, call()));
    await keep(() => session.execute({ sql: "SELEC marca-xyz", params: [], limits: WIDE }, call()));
    await keep(() =>
      session.execute(
        { sql: `SELECT * FROM \`${SIMULATED_DATASET}\`.\`no_existe\``, params: [], limits: WIDE },
        call(),
      ),
    );
    await keep(() => session.start({ sql: largo, params: [], limits: WIDE }, call()));
    await keep(() => session.introspect({ maxResources: 10 }, call()));
    simulation.source.revokeTokens();
    await keep(() => session.estimate({ sql: largo, params: [] }, call()));
    await session.close();
    await keep(() => connector.open(simulation.wrongCredential, withNetwork));
    await keep(() => connector.test(simulation.wrongCredential, withNetwork));
    await keep(() => connector.test(simulation.writer, withNetwork));
    await keep(() => connector.test(simulation.noReadPermission, withNetwork));
    await keep(() => connector.test(simulation.unreachable, withNetwork));

    const body = (pem: string) => pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
    const secrets = [...simulation.secrets.map(body), ...simulation.secrets, ...seen];
    // El archivo entero, que trae nombres que sí pueden salir (el proyecto, la cuenta): solo
    // se busca completo.
    const files = [simulation.config, simulation.writer, simulation.wrongCredential].map((c) =>
      String(c.credentials),
    );
    // Hay que haber visto de verdad una ficha y un pedido firmado, o la búsqueda no prueba nada.
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.some((text) => text.startsWith("ya29."))).toBe(true);
    expect(seen.some((text) => text.split(".").length === 3 && text.startsWith("eyJ"))).toBe(true);
    expect(errors.length).toBeGreaterThanOrEqual(3);
    const everything = { outputs, errors, logged: context.logged };
    expect(leaksIn(everything, secrets)).toEqual([]);
    const texts = textsIn(everything);
    for (const file of files) expect(texts.some((text) => text.includes(file))).toBe(false);
  });

  it("el tipo de sentencia que dice la fuente llega al mensaje limpio y corto", async () => {
    const seen: string[] = [];
    const simulation = await simulate({
      transport: recording(seen),
      // Un tipo armado que repite la ficha y es larguísimo.
      statementTypeOf: () =>
        `${seen.find((text) => text.startsWith("ya29.")) ?? ""}${"x".repeat(500)}`,
    });
    const session = await open(simulation);
    const error = await thrown(() =>
      session.execute({ sql: largo, params: [], limits: WIDE }, call()),
    );
    // La ficha se vio al ensayar: la fuente la repitió en lo que dijo que era la consulta.
    const token = seen.find((text) => text.startsWith("ya29.")) ?? "";
    expect(token).not.toBe("");
    expect(sourceErrorClass(error)).toBe("permission");
    expect(leaksIn(error, [token])).toEqual([]);
    expect(error).toBeInstanceOf(SourceError);
    const message = error instanceof SourceError ? (error.sourceMessage ?? "") : "";
    expect(message.length).toBeLessThanOrEqual("statement type: ".length + 64);
    await session.close();
  });

  it("un error de la fuente que repite la ficha no la deja pasar", async () => {
    const seen: string[] = [];
    const base = await simulate({ transport: recording(seen) });
    const session = await open(base);
    await session.estimate({ sql: largo, params: [] }, call());
    const token = seen.find((text) => text.startsWith("ya29.")) ?? "";
    expect(token).not.toBe("");
    // La fuente de mentira repite la consulta en su mensaje: si la consulta trae la ficha...
    const error = await thrown(() =>
      session.execute({ sql: `SELEC ${token}`, params: [], limits: WIDE }, call()),
    );
    expect(error).toBeInstanceOf(SourceError);
    expect(leaksIn(error, [token])).toEqual([]);
    await session.close();
  });
});
