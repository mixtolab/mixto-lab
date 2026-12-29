/**
 * F1 speed criterion, second part: "the engine's own cost without cache, discounting the source, is under
 * 50 ms" (task 21, ADR 0124). It is not a test: it says how long it takes and judges it against the
 * threshold in its output, but does not fail the suite or depend on it.
 *
 *   pnpm --filter @mixto/web medir:motor        (inside the turn: `lockf -k ~/.mixto/ci-local.turno ...`)
 *
 * It is an in-process measurement, with the real thing minus the source: the app database (Postgres, with
 * its migrations), the queue slots, the history, the permissions and the "no cache" policy. The only
 * made-up thing is the source (an in-memory source with made-up data), and the time spent inside it is
 * measured: opening the session, executing, reading each batch of rows and closing. The engine cost is
 * what is left: the time of the whole `runQuery` minus that.
 *
 * The same query is repeated 100 times after 10 of warm-up, at three result sizes (10, 1,000 and 10,000
 * rows). The criterion is judged at 1,000 rows, through the published dataset.
 *
 * It is also measured with 10 people at once (team decision, 23-Nov-2026: the criterion reads "up to 1,000
 * rows and up to 10 people at once"): rounds of 10 queries launched together in the same process, with the
 * factory policy (4 at once and the rest in the queue). Each query is discounted only its own time in the
 * source (the counter goes per query, with `AsyncLocalStorage`). What is left includes the queue wait and
 * the processor being shared among the 10, so it is an upper bound of the engine's own cost, not its
 * isolated cost.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { closeDatabase, createDatabase } from "@mixto/db";
import { createConnection } from "../src/server/connections";
import { createDataset, saveVersion } from "../src/server/datasets";
import {
  fingerprintKey,
  type QueryRunDeps,
  type QueryRunRequest,
  runQuery,
} from "../src/server/query-run";
import { STORED_SECRETS_PURPOSE } from "../src/server/secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "../src/server/test-helpers";
import {
  avisoDeCarga,
  baseNueva,
  corridas,
  describirMaquina,
  mediana,
  ms,
  nombreUnico,
  percentil,
} from "./medir-comun";

const UMBRAL_MS = 50;
const REPETICIONES = 100;
const CALENTAMIENTO = 10;
const TAMANOS = [10, 1000, 10_000] as const;
const TAMANO_DEL_CRITERIO = 1000;

const COLUMNAS = [
  { name: "id", type: "integer" as const },
  { name: "region", type: "text" as const },
  { name: "sucursal", type: "integer" as const },
  { name: "vendedora", type: "text" as const },
  { name: "documento", type: "text" as const },
];
const REGIONES = ["norte", "sur", "centro", "este", "oeste"];

function tabla(filas: number) {
  return {
    path: ["tienda", `ventas_${filas}`],
    kind: "table" as const,
    columns: COLUMNAS,
    rows: Array.from({ length: filas }, (_, i) => [
      i + 1,
      REGIONES[i % REGIONES.length] ?? "norte",
      (i % 40) * 10,
      `Persona ${i % 97}`,
      `DOC-${String(i + 1).padStart(6, "0")}`,
    ]),
  };
}

/** What the source spends, added up: the time of each call to the connector and its cursors. */
class Reloj {
  total = 0;
  /** The counter of the query in progress, to discount from each only its source. */
  readonly porConsulta = new AsyncLocalStorage<{ total: number }>();
  async medir<T>(trabajo: () => Promise<T>): Promise<T> {
    const inicio = performance.now();
    try {
      return await trabajo();
    } finally {
      const gastado = performance.now() - inicio;
      this.total += gastado;
      const propio = this.porConsulta.getStore();
      if (propio) propio.total += gastado;
    }
  }
}

type Conector = ReturnType<typeof createMemorySqlConnector>;

/**
 * The connector with each call measured. Everything that goes through the session and through the
 * result cursor is wrapped: that way what the source takes, much or little, does not count as
 * engine cost.
 */
function medido(interno: Conector, reloj: Reloj): Conector {
  return {
    ...interno,
    open: (config, contexto) =>
      reloj.medir(async () => {
        const sesion = await interno.open(config, contexto);
        const envuelta = { ...sesion };
        // Only the session methods; `close` and `execute` are those a query uses.
        const original = sesion as unknown as Record<string, unknown>;
        const destino = envuelta as unknown as Record<string, unknown>;
        for (const nombre of Object.keys(original)) {
          const valor = original[nombre];
          if (typeof valor !== "function") continue;
          destino[nombre] = (...args: unknown[]) =>
            reloj.medir(async () => {
              const resultado = await (valor as (...a: unknown[]) => unknown).apply(sesion, args);
              return nombre === "execute" || nombre === "read" || nombre === "collect"
                ? cursorMedido(resultado as Cursor, reloj)
                : resultado;
            });
        }
        return envuelta;
      }),
  };
}

interface Cursor {
  next(): Promise<unknown>;
  close(): Promise<void>;
  [clave: string]: unknown;
}

function cursorMedido(interno: Cursor, reloj: Reloj): Cursor {
  const envuelto: Cursor = Object.create(interno);
  envuelto.next = () => reloj.medir(() => interno.next());
  envuelto.close = () => reloj.medir(() => interno.close());
  return envuelto;
}

interface Medida {
  readonly total: number[];
  readonly motor: number[];
}

async function repetir(
  correr: () => Promise<unknown>,
  reloj: Reloj,
  veces: number,
): Promise<Medida> {
  const total: number[] = [];
  const motor: number[] = [];
  for (let i = 0; i < veces; i += 1) {
    reloj.total = 0;
    const inicio = performance.now();
    await correr();
    const entero = performance.now() - inicio;
    total.push(entero);
    motor.push(entero - reloj.total);
  }
  return { total, motor };
}

/**
 * Rounds of `personas` queries launched at once. Returns one sample per query, and how many queries
 * went through the source (if one did not touch it, the per-query counter does not work and it warns).
 */
async function repetirJuntas(
  correr: () => Promise<unknown>,
  reloj: Reloj,
  rondas: number,
  personas: number,
): Promise<Medida & { readonly sinFuente: number }> {
  const total: number[] = [];
  const motor: number[] = [];
  let sinFuente = 0;
  for (let i = 0; i < rondas; i += 1) {
    const muestras = await Promise.all(
      Array.from({ length: personas }, () => {
        const propio = { total: 0 };
        return reloj.porConsulta.run(propio, async () => {
          const inicio = performance.now();
          await correr();
          return { entero: performance.now() - inicio, fuente: propio.total };
        });
      }),
    );
    for (const { entero, fuente } of muestras) {
      total.push(entero);
      motor.push(entero - fuente);
      if (fuente === 0) sinFuente += 1;
    }
  }
  return { total, motor, sinFuente };
}

async function main(): Promise<void> {
  const maquina = describirMaquina();
  const base = await baseNueva(nombreUnico("mixto_medir_motor"));
  const db = createDatabase(base.url, { poolMax: 8 });
  try {
    const reloj = new Reloj();
    const fuente = createSampleSource({ tables: TAMANOS.map(tabla) });
    const registro = createConnectorRegistry();
    registro.register(medido(createMemorySqlConnector([fuente]), reloj));
    const deps: QueryRunDeps = {
      db,
      box: createSecretBox({
        keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
        purpose: STORED_SECRETS_PURPOSE,
      }),
      registry: registro,
      network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
      logger: createLogger({ level: "error", sink: () => {} }),
      limits: {
        maxRows: 100_000,
        timeoutMs: 60_000,
        maxResultBytes: 50 * 1024 * 1024,
        maxBytesRead: 10 ** 9,
      },
      // The installation's factory policy (`QUERY_MAX_CONCURRENT` and the others).
      concurrency: { maxConcurrent: 4, maxWaiting: 16, maxWaitMs: 30_000 },
      fingerprintKey: fingerprintKey("secreto-de-la-medicion-del-motor-123456"),
      // Without `queryCache`: everything comes from the source, the "no cache" policy.
    };

    const espacio = await insertWorkspace(db, `medicion-${uuidv7().slice(-8)}`, "XTS");
    const ana: Actor = await addMember(
      db,
      espacio,
      (await insertUser(db, `ana-${uuidv7()}@ejemplo.test`)).id,
      OWNER_ROLE,
    );
    const conexion = (
      await createConnection(roomy(deps), ana, {
        workspaceId: espacio,
        name: "Tienda de la medición",
        connectorId: "memory-sql",
        config: {
          host: SAMPLE_HOST,
          port: 7000,
          user: "lectora",
          password: SAMPLE_PASSWORD,
        },
      })
    ).id;

    const consulta = (filas: number) => `select * from "tienda"."ventas_${filas}"`;
    const datasets = new Map<number, string>();
    for (const filas of TAMANOS) {
      const creado = await createDataset({ db }, ana, {
        workspaceId: espacio,
        connectionId: conexion,
        name: `Ventas ${filas}`,
        query: consulta(filas),
        definition: { parameters: [], columns: [], references: [], summaryOf: null },
      });
      await saveVersion({ db }, ana, {
        workspaceId: espacio,
        datasetId: creado.id,
        publish: true,
      });
      datasets.set(filas, creado.id);
    }

    const pedido = (filas: number, suelta: boolean): QueryRunRequest => ({
      target: suelta
        ? {
            kind: "ad_hoc",
            connectionId: conexion,
            text: consulta(filas),
            parameters: [],
          }
        : {
            kind: "dataset",
            datasetId: datasets.get(filas) ?? "",
            source: "published",
          },
      params: {},
      origin: "editor",
    });

    const n = corridas();
    const filas: string[] = [];
    const juicio: string[] = [];
    for (const suelta of [false, true]) {
      for (const tamano of TAMANOS) {
        const correr = () => runQuery(deps, ana, espacio, pedido(tamano, suelta));
        await repetir(correr, reloj, CALENTAMIENTO);
        const porCorrida: Medida[] = [];
        for (let i = 0; i < n; i += 1) porCorrida.push(await repetir(correr, reloj, REPETICIONES));
        const p95Motor = porCorrida.map((c) => percentil(c.motor, 95));
        const p50Motor = porCorrida.map((c) => percentil(c.motor, 50));
        const p95Total = porCorrida.map((c) => percentil(c.total, 95));
        const cifra = mediana(p95Motor);
        filas.push(
          `| ${suelta ? "consulta suelta" : "dataset publicado"} | ${tamano} | ${ms(mediana(p50Motor))} | ${ms(cifra)} | ${p95Motor.map((v) => v.toFixed(1)).join(" / ")} | ${ms(mediana(p95Total))} |`,
        );
        if (!suelta && tamano === TAMANO_DEL_CRITERIO) {
          juicio.push(
            `Criterio (dataset publicado, ${tamano} filas, sin caché): costo propio del motor, p95 = ${ms(cifra)} (mediana de ${n} corridas de ${REPETICIONES}); umbral ${UMBRAL_MS} ms: ${cifra < UMBRAL_MS ? "CUMPLE" : "NO CUMPLE"}.`,
          );
        }
      }
    }

    // With 10 people at once: published dataset, criterion size.
    const PERSONAS = 10;
    const juntas = () => runQuery(deps, ana, espacio, pedido(TAMANO_DEL_CRITERIO, false));
    await repetirJuntas(juntas, reloj, CALENTAMIENTO, PERSONAS);
    const corridasJuntas: Medida[] = [];
    let sinFuente = 0;
    for (let i = 0; i < n; i += 1) {
      const m = await repetirJuntas(juntas, reloj, REPETICIONES, PERSONAS);
      sinFuente += m.sinFuente;
      corridasJuntas.push(m);
    }
    const p95Juntas = corridasJuntas.map((c) => percentil(c.motor, 95));
    const cifraJuntas = mediana(p95Juntas);
    filas.push(
      `| dataset publicado, ${PERSONAS} a la vez | ${TAMANO_DEL_CRITERIO} | ${ms(mediana(corridasJuntas.map((c) => percentil(c.motor, 50))))} | ${ms(cifraJuntas)} | ${p95Juntas.map((v) => v.toFixed(1)).join(" / ")} | ${ms(mediana(corridasJuntas.map((c) => percentil(c.total, 95))))} |`,
    );
    juicio.push(
      `Criterio con ${PERSONAS} personas a la vez (dataset publicado, ${TAMANO_DEL_CRITERIO} filas, sin caché; cota alta: incluye la espera en la cola): p95 = ${ms(cifraJuntas)} (mediana de ${n} corridas de ${REPETICIONES} rondas); umbral ${UMBRAL_MS} ms: ${cifraJuntas < UMBRAL_MS ? "CUMPLE" : "NO CUMPLE"}.`,
      sinFuente === 0
        ? "Control: todas las consultas de las rondas pasaron por la fuente (el descuento por consulta funciona)."
        : `AVISO: ${sinFuente} consultas no pasaron por la fuente: el descuento por consulta no es de fiar.`,
    );

    process.stdout.write(
      [
        "## Costo propio del motor sin caché (en proceso)",
        "",
        maquina.texto,
        "",
        `Repeticiones: ${CALENTAMIENTO} de calentamiento y ${REPETICIONES} por corrida; ${n} corridas.`,
        "",
        "| Qué corre | Filas | Mediana del motor | p95 del motor (mediana de corridas) | p95 de cada corrida (ms) | p95 total (con la fuente) |",
        "| --- | --- | --- | --- | --- | --- |",
        ...filas,
        "",
        ...juicio,
        avisoDeCarga(maquina),
        "",
      ].join("\n"),
    );
  } finally {
    await closeDatabase(db);
    await base.borrar();
  }
}

await main();
