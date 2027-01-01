/**
 * Measurement of the bar for F1 (task 21, ADR 0124): what is measured against the already built app.
 * It is not a test: it brings up the app like `medir-vara.ts` (F0) and writes Markdown tables for the
 * internal record. The engine cost without cache goes apart (`medir-motor.ts`).
 *
 *   pnpm --filter @mixto/web build
 *   lockf -k ~/.mixto/ci-local.turno pnpm --filter @mixto/web medir:vara
 *
 * It measures, in an app with a single instance, its own database and a free port (never those of the
 * walkthroughs):
 *   1. the F0 frame screens, again, to have "today's F0" on this machine;
 *   2. a response from the cache, through the route of running a published dataset: median and p95 at
 *      100, 1,000 and 100,000 rows, with one person, and with 10 and 100 at once as data;
 *   3. the editor grid with 100,000 rows, on Chromium: time to the first rows, the longest task
 *      while they arrive and are drawn, the frames on scrolling and the rows in the tree.
 *
 * Each measurement is repeated in `MEDIR_CORRIDAS` runs (3 by default) and the figure noted is the
 * median of the p95s of the runs. The rules it is judged with are in the document and here above each
 * constant.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { appEnvironment } from "./env";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import {
  avisoDeCarga,
  baseNueva,
  corridas,
  describirMaquina,
  esperar,
  mediana,
  ms,
  nombreUnico,
  percentil,
  puertoLibre,
  tiempo,
} from "./medir-comun";

/** `MEDIR_REPETICIONES` lowers the repetitions to debug the script; the noted figures use 100. */
const REPETICIONES = Number(process.env.MEDIR_REPETICIONES ?? "100");

/**
 * Thresholds of the plan (the internal record, "Velocidad") and the rules of "without stalling" (ADR
 * 0124).
 */
const UMBRAL_CACHE_P95_MS = 100;
/** The size the cached response is judged with; the others are data. */
const FILAS_DEL_CRITERIO = 1000;
const FILAS_GRILLA = 100_000;
/** How many times the processor is slowed in the grid measurement given as data. */
const LENTITUD = 4;
/** Two frames at 60 Hz: more than that is noticed on scrolling. */
const UMBRAL_CUADRO_P95_MS = 33;
/** Responding to the person in under 100 ms: no browser task goes over this. */
const UMBRAL_TAREA_MS = 100;
/** The rows the grid paints at most, with 100,000 loaded. */
const UMBRAL_FILAS_EN_EL_ARBOL = 200;

const TAMANOS_CACHE = [100, FILAS_DEL_CRITERIO, FILAS_GRILLA] as const;

const API = `/api/w/${ESPACIO.direccion}`;

interface Pagina {
  readonly nombre: string;
  readonly ruta: string;
  readonly cabeceras: Record<string, string>;
}

/** What the page measures on receiving and drawing the rows, and on scrolling. */
interface MedidaGrilla {
  readonly primerasFilasMs: number;
  readonly todasMs: number;
  readonly tareaMasLargaLlegadaMs: number;
  readonly tareasLargasLlegada: number;
  readonly tareaMasLargaDesplazandoMs: number;
  readonly cuadrosMs: readonly number[];
  readonly filasMaximasEnElArbol: number;
  /** What the response of the run route weighs, in bytes. */
  readonly bytesDeLaRespuesta: number;
}

/**
 * What runs inside the page goes as text: `tsx` adds helpers to the functions passed to
 * `page.evaluate` (`__name`) and the page does not have them.
 */
const OBSERVAR = `(total) => {
  const m = { t0: 0, primeras: null, todas: null, tareas: [] };
  window.__m = m;
  new PerformanceObserver((lista) => {
    for (const e of lista.getEntries()) m.tareas.push({ start: e.startTime, dur: e.duration });
  }).observe({ type: "longtask" });
  new MutationObserver(() => {
    const tabla = document.querySelector("table[aria-rowcount]");
    if (!tabla) return;
    if (m.primeras === null && tabla.querySelector("tbody tr[aria-rowindex]")) m.primeras = performance.now();
    if (m.todas === null && tabla.getAttribute("aria-rowcount") === String(total + 1)) m.todas = performance.now();
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-rowcount"] });
}`;

/** The observer's control: a long task on purpose has to appear, or nothing is measured. */
const TAREA_DE_CONTROL = `async () => {
  // Dentro de una tarea del navegador (un temporizador): lo que corre por el protocolo de
  // depuración no cuenta como tarea y el observador no lo ve.
  await new Promise((r) => setTimeout(() => {
    const hasta = performance.now() + 150;
    while (performance.now() < hasta) { /* ocupa el hilo a propósito */ }
    r(undefined);
  }, 0));
  await new Promise((r) => setTimeout(r, 400));
  return window.__m.tareas.filter((t) => t.dur >= 100).length;
}`;

const MARCAR_INICIO = "() => { window.__m.t0 = performance.now(); }";

const LEER_LLEGADA = `() => {
  const m = window.__m;
  const tareas = m.tareas.filter((t) => t.start >= m.t0);
  return {
    primeras: (m.primeras === null ? NaN : m.primeras) - m.t0,
    todas: (m.todas === null ? NaN : m.todas) - m.t0,
    masLarga: tareas.reduce((a, t) => Math.max(a, t.dur), 0),
    cuantas: tareas.length,
    desde: m.tareas.length,
  };
}`;

/**
 * Scrolling: one frame after another, 50 rows per frame (a strong fling) end to end, then big jumps
 * and back and forth. The time between one frame and the next and the rows there are in the tree at
 * each one are noted.
 */
const DESPLAZAR = `async (desde) => {
  const m = window.__m;
  const vista = document.querySelector('[aria-label="Filas de la tabla"]');
  if (!vista) throw new Error("no está la grilla");
  const cuadros = [];
  let maxFilas = 0;
  const cuadro = () => new Promise((r) => requestAnimationFrame(r));
  const total = vista.scrollHeight - vista.clientHeight;
  let anterior = await cuadro();
  const paso = async (arriba) => {
    vista.scrollTop = Math.max(0, Math.min(total, arriba));
    const ahora = await cuadro();
    cuadros.push(ahora - anterior);
    anterior = ahora;
    maxFilas = Math.max(maxFilas, vista.querySelectorAll("tbody tr").length);
  };
  for (let i = 0; i < 300; i += 1) await paso(i * 50 * 32);
  for (let i = 0; i < 60; i += 1) await paso(total - i * 4000 * 32);
  for (let i = 0; i < 60; i += 1) await paso((i % 2 === 0 ? 0.5 : 0.25) * total);
  await new Promise((r) => setTimeout(r, 500));
  return { cuadros, maxFilas, masLarga: m.tareas.slice(desde).reduce((a, t) => Math.max(a, t.dur), 0) };
}`;

/**
 * `lentitud` slows the browser processor that many times (data, not criterion): a fast machine hides
 * the long tasks a modest laptop would have.
 */
async function medirGrilla(page: Page, dataset: string, lentitud = 1): Promise<MedidaGrilla> {
  if (lentitud > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: lentitud });
  }
  // Opening the table reads its rows on its own: that reading is left out, to measure from touching
  // the button to the rows.
  await page.route(`**${API}/queries/run`, (route) => route.abort(), { times: 1 });
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const boton = page.getByRole("button", { name: "Leer las filas", exact: true });
  await boton.waitFor({ state: "visible" });
  await page.evaluate(`(${OBSERVAR})(${FILAS_GRILLA})`);
  const vistas = (await page.evaluate(`(${TAREA_DE_CONTROL})()`)) as number;
  if (vistas < 1)
    throw new Error("el observador de tareas largas no vio la tarea de control: no se puede medir");
  await page.evaluate(`(${MARCAR_INICIO})()`);
  const respuesta = page.waitForResponse((r) => r.url().includes(`${API}/queries/run`));
  await boton.click();
  // With a function and not with text: the app's content policy does not allow evaluating text
  // there.
  await page.waitForFunction(
    () => (window as unknown as { __m: { todas: number | null } }).__m.todas !== null,
    null,
    { timeout: 180_000 },
  );
  // A breather for the tasks that follow drawing to arrive (the browser reports them late).
  await page.waitForTimeout(1500);
  const llegada = (await page.evaluate(`(${LEER_LLEGADA})()`)) as {
    primeras: number;
    todas: number;
    masLarga: number;
    cuantas: number;
    desde: number;
  };
  const bytesDeLaRespuesta = (await (await respuesta).body()).length;
  const desplazamiento = (await page.evaluate(`(${DESPLAZAR})(${llegada.desde})`)) as {
    cuadros: number[];
    maxFilas: number;
    masLarga: number;
  };
  return {
    primerasFilasMs: llegada.primeras,
    todasMs: llegada.todas,
    tareaMasLargaLlegadaMs: llegada.masLarga,
    tareasLargasLlegada: llegada.cuantas,
    tareaMasLargaDesplazandoMs: desplazamiento.masLarga,
    cuadrosMs: desplazamiento.cuadros,
    filasMaximasEnElArbol: desplazamiento.maxFilas,
    bytesDeLaRespuesta,
  };
}

/** Adds a run's repetitions to the list of runs of its measurement. */
function agregar(mapa: Record<string, number[][]>, clave: string, tiempos: number[]): void {
  const lista = mapa[clave] ?? [];
  lista.push(tiempos);
  mapa[clave] = lista;
}

async function main(): Promise<void> {
  const maquina = describirMaquina();
  const veces = corridas();
  const base = await baseNueva(nombreUnico("mixto_medir_f1"));
  const puerto = await puertoLibre();
  const url = `http://localhost:${puerto}`;
  const archivos = await mkdtemp(join(tmpdir(), "mixto-medir-f1-"));
  const fuente = {
    nombre: nombreUnico("medir_f1_fuente"),
    clave: "clave-inventada-de-la-medicion-7731",
  };
  let servidor: ChildProcess | null = null;
  let fuenteCreada = false;
  try {
    // The standalone output does not bring the static files: they are copied beside it, as on
    // deploying.
    await cp(".next/static", ".next/standalone/apps/web/.next/static", { recursive: true });
    servidor = spawn(process.execPath, [".next/standalone/apps/web/server.js"], {
      stdio: "ignore",
      env: {
        ...process.env,
        ...appEnvironment(archivos),
        DATABASE_URL: base.url,
        APP_URL: url,
        // The installation row ceiling, the factory one: the walkthroughs lower it to 20.
        QUERY_MAX_ROWS: "100000",
        // The measurement source lives in the same Postgres as the installation: without this, the
        // connections do not reach it (ADR 0121).
        CONNECTOR_INSTALLATION_ALLOW: "database",
        PORT: String(puerto),
        HOSTNAME: "localhost",
      },
    });
    await esperar(`${url}/login`, 120_000);

    const navegador = await chromium.launch(
      process.env.FLOWS_CHROMIUM_PATH ? { executablePath: process.env.FLOWS_CHROMIUM_PATH } : {},
    );
    try {
      const contexto = await navegador.newContext({ baseURL: url, locale: "es-ES" });
      const page = await contexto.newPage();
      await completarPrimerArranque(page);
      const cookies = (await contexto.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
      const cabeceras = { cookie: cookies, origin: url };

      // The data: eight-column tables with made-up data.
      const tablas: Record<string, string> = {};
      for (const filas of TAMANOS_CACHE) {
        tablas[`ventas_${filas}`] =
          `select n as id, 'Cliente ' || (n % 997) as nombre, (n * 7 % 100000)::numeric / 100 as monto, ` +
          `date '2026-01-01' + (n % 365) as fecha, (array['abierta','cerrada','anulada'])[1 + n % 3] as estado, ` +
          `(array['norte','sur','centro','este'])[1 + n % 4] as region, 'Nota número ' || n as nota, ` +
          `timestamptz '2026-01-01 00:00:00+00' + (n || ' seconds')::interval as creada ` +
          `from generate_series(1, ${filas}) as n`;
      }
      await crearFuente(fuente, tablas);
      fuenteCreada = true;
      const conexion = await conectarFuente(contexto.request, fuente, "Fuente de la medición");

      const nuevoDataset = async (nombre: string, consulta: string, publicar: boolean) => {
        const creado = await contexto.request.post(`${API}/datasets`, {
          data: { connectionId: conexion, name: nombre },
        });
        const { id } = (await creado.json()) as { id: string };
        const guardado = await contexto.request.put(`${API}/datasets/${id}/draft`, {
          data: {
            query: consulta,
            definition: { parameters: [], columns: [], references: [], summaryOf: null },
            expectedRevision: 1,
          },
        });
        if (guardado.status() !== 200)
          throw new Error(`el borrador respondió ${guardado.status()}`);
        if (publicar) {
          const publicada = await contexto.request.post(`${API}/datasets/${id}/versions`, {
            data: { publish: true },
          });
          if (publicada.status() !== 201)
            throw new Error(`publicar respondió ${publicada.status()}`);
          const politica = await contexto.request.put(`${API}/datasets/${id}/cache`, {
            data: { policy: { kind: "duration", seconds: 3600 } },
          });
          if (politica.status() !== 200)
            throw new Error(`la política respondió ${politica.status()}`);
        }
        return id;
      };

      const conCache = new Map<number, string>();
      for (const filas of TAMANOS_CACHE) {
        conCache.set(
          filas,
          await nuevoDataset(
            `Ventas ${filas} en caché`,
            `select * from ${fuente.nombre}.ventas_${filas} order by id`,
            true,
          ),
        );
      }
      const paraLaGrilla = await nuevoDataset(
        "Ventas para la grilla",
        `select * from ${fuente.nombre}.ventas_${FILAS_GRILLA} order by id`,
        false,
      );

      // What is measured.
      const pantallas: Pagina[] = [
        { nombre: "Entrar (pública)", ruta: "/login", cabeceras: {} },
        { nombre: "Inicio del espacio", ruta: `/w/${ESPACIO.direccion}`, cabeceras },
        { nombre: "Miembros", ruta: `/w/${ESPACIO.direccion}/settings/members`, cabeceras },
        { nombre: "Auditoría", ruta: `/w/${ESPACIO.direccion}/settings/audit`, cabeceras },
      ];
      const f0: Record<string, number[][]> = {};
      const cache: Record<string, number[][]> = {};
      const simultaneas: Record<string, number[][]> = {};
      const grilla: MedidaGrilla[] = [];
      const grillaLenta: MedidaGrilla[] = [];

      const correrCache = (filas: number) =>
        tiempo(`${url}${API}/queries/run`, cabeceras, {
          datasetId: conCache.get(filas),
          source: "published",
        });

      // The first call fills the cache; the following ones have to come from it. It is checked: a
      // figure from the source is not a cache figure.
      for (const filas of TAMANOS_CACHE) {
        await correrCache(filas);
        const respuesta = await fetch(`${url}${API}/queries/run`, {
          method: "POST",
          headers: { ...cabeceras, "content-type": "application/json" },
          body: JSON.stringify({ datasetId: conCache.get(filas), source: "published" }),
        });
        const cuerpo = (await respuesta.json()) as { origin?: string; rows?: unknown[] };
        if (cuerpo.origin !== "cache" || cuerpo.rows?.length !== filas)
          throw new Error(
            `la respuesta de ${filas} filas no salió de la caché (origen ${cuerpo.origin}, ${cuerpo.rows?.length} filas)`,
          );
      }

      for (let corrida = 0; corrida < veces; corrida += 1) {
        for (const { nombre, ruta, cabeceras: cab } of pantallas) {
          await tiempo(`${url}${ruta}`, cab);
          const tiempos: number[] = [];
          for (let i = 0; i < REPETICIONES; i += 1)
            tiempos.push(await tiempo(`${url}${ruta}`, cab));
          agregar(f0, nombre, tiempos);
        }
        for (const filas of TAMANOS_CACHE) {
          await correrCache(filas);
          const tiempos: number[] = [];
          for (let i = 0; i < REPETICIONES; i += 1) tiempos.push(await correrCache(filas));
          agregar(cache, `${filas}`, tiempos);
        }
        for (const personas of [10, 100]) {
          const tiempos: number[] = [];
          for (let ronda = 0; ronda < 5; ronda += 1) {
            const lote = await Promise.all(
              Array.from({ length: personas }, () => correrCache(FILAS_DEL_CRITERIO)),
            );
            tiempos.push(...lote);
          }
          agregar(simultaneas, `${personas}`, tiempos);
        }
        const normal = await contexto.newPage();
        grilla.push(await medirGrilla(normal, paraLaGrilla));
        await normal.close();
        const lenta = await contexto.newPage();
        grillaLenta.push(await medirGrilla(lenta, paraLaGrilla, LENTITUD));
        await lenta.close();
      }

      const cifra = (corridasDeTiempos: readonly number[][] | undefined, p: number) =>
        mediana((corridasDeTiempos ?? []).map((c) => percentil(c, p)));
      const lista = (corridasDeTiempos: readonly number[][] | undefined) =>
        (corridasDeTiempos ?? []).map((c) => percentil(c, 95).toFixed(1)).join(" / ");

      const filasF0 = pantallas.map(
        ({ nombre }) =>
          `| ${nombre} | 1 | ${ms(cifra(f0[nombre], 50))} | ${ms(cifra(f0[nombre], 95))} | ${lista(f0[nombre])} |`,
      );
      const filasCache = TAMANOS_CACHE.map(
        (filas) =>
          `| ${filas}${filas === FILAS_DEL_CRITERIO ? " (criterio)" : ""} | 1 | ${ms(cifra(cache[`${filas}`], 50))} | ${ms(cifra(cache[`${filas}`], 95))} | ${lista(cache[`${filas}`])} |`,
      );
      const filasSimultaneas = Object.keys(simultaneas).map(
        (personas) =>
          `| ${FILAS_DEL_CRITERIO} | ${personas} | ${ms(cifra(simultaneas[personas], 50))} | ${ms(cifra(simultaneas[personas], 95))} | ${lista(simultaneas[personas])} |`,
      );
      const p95Cache = cifra(cache[`${FILAS_DEL_CRITERIO}`], 95);

      const cuadrosP95 = grilla.map((g) => percentil(g.cuadrosMs, 95));
      const filaGrilla = (nombre: string, valores: number[], unidad = "ms") =>
        `| ${nombre} | ${mediana(valores).toFixed(1)} ${unidad} | ${valores.map((v) => v.toFixed(1)).join(" / ")} |`;
      const tablaGrilla = (medidas: MedidaGrilla[]): string[] => [
        "| Qué | Mediana de las corridas | Cada corrida |",
        "| --- | --- | --- |",
        filaGrilla(
          "Hasta las primeras filas (clic en Ejecutar → primera fila en pantalla)",
          medidas.map((g) => g.primerasFilasMs),
        ),
        filaGrilla(
          `Hasta las ${FILAS_GRILLA} filas en la grilla`,
          medidas.map((g) => g.todasMs),
        ),
        filaGrilla(
          "Tarea más larga al llegar y dibujar",
          medidas.map((g) => g.tareaMasLargaLlegadaMs),
        ),
        filaGrilla(
          "Tareas de más de 50 ms al llegar y dibujar",
          medidas.map((g) => g.tareasLargasLlegada),
          "tareas",
        ),
        filaGrilla(
          "Cuadro al desplazarse, p95",
          medidas.map((g) => percentil(g.cuadrosMs, 95)),
        ),
        filaGrilla(
          "Cuadro al desplazarse, el peor",
          medidas.map((g) => Math.max(...g.cuadrosMs)),
        ),
        filaGrilla(
          "Tarea más larga al desplazarse",
          medidas.map((g) => g.tareaMasLargaDesplazandoMs),
        ),
        filaGrilla(
          "Filas en el árbol, el máximo",
          medidas.map((g) => g.filasMaximasEnElArbol),
          "filas",
        ),
        filaGrilla(
          "Peso de la respuesta que llega al navegador",
          medidas.map((g) => g.bytesDeLaRespuesta / 2 ** 20),
          "MB",
        ),
      ];
      const juicios = [
        `Respuesta desde caché, ${FILAS_DEL_CRITERIO} filas, una persona: p95 = ${ms(p95Cache)} (mediana de ${veces} corridas de ${REPETICIONES}); umbral ${UMBRAL_CACHE_P95_MS} ms: ${p95Cache < UMBRAL_CACHE_P95_MS ? "CUMPLE" : "NO CUMPLE"}.`,
        `Grilla, filas en el árbol: máximo ${Math.max(...grilla.map((g) => g.filasMaximasEnElArbol))} con ${FILAS_GRILLA} cargadas; umbral ${UMBRAL_FILAS_EN_EL_ARBOL}: ${Math.max(...grilla.map((g) => g.filasMaximasEnElArbol)) <= UMBRAL_FILAS_EN_EL_ARBOL ? "CUMPLE" : "NO CUMPLE"}.`,
        `Grilla, cuadro al desplazarse: p95 = ${mediana(cuadrosP95).toFixed(1)} ms; umbral ${UMBRAL_CUADRO_P95_MS} ms: ${mediana(cuadrosP95) <= UMBRAL_CUADRO_P95_MS ? "CUMPLE" : "NO CUMPLE"}.`,
        `Grilla, tarea más larga al llegar y dibujar las filas: ${mediana(grilla.map((g) => g.tareaMasLargaLlegadaMs)).toFixed(1)} ms; umbral ${UMBRAL_TAREA_MS} ms: ${mediana(grilla.map((g) => g.tareaMasLargaLlegadaMs)) <= UMBRAL_TAREA_MS ? "CUMPLE" : "NO CUMPLE"}.`,
        `Grilla, tarea más larga al desplazarse: ${mediana(grilla.map((g) => g.tareaMasLargaDesplazandoMs)).toFixed(1)} ms; umbral ${UMBRAL_TAREA_MS} ms: ${mediana(grilla.map((g) => g.tareaMasLargaDesplazandoMs)) <= UMBRAL_TAREA_MS ? "CUMPLE" : "NO CUMPLE"}.`,
        `Dato (no es criterio): con el procesador ${LENTITUD} veces más lento, la tarea más larga al llegar y dibujar es ${mediana(grillaLenta.map((g) => g.tareaMasLargaLlegadaMs)).toFixed(1)} ms y el cuadro al desplazarse, p95, ${mediana(grillaLenta.map((g) => percentil(g.cuadrosMs, 95))).toFixed(1)} ms (la misma regla daría: ${mediana(grillaLenta.map((g) => g.tareaMasLargaLlegadaMs)) <= UMBRAL_TAREA_MS ? "cumple" : "no cumple"} en tareas, ${mediana(grillaLenta.map((g) => percentil(g.cuadrosMs, 95))) <= UMBRAL_CUADRO_P95_MS ? "cumple" : "no cumple"} en cuadros).`,
      ];

      process.stdout.write(
        [
          "## La app construida, por HTTP y con el navegador",
          "",
          maquina.texto,
          "",
          `Una instancia de la app (salida standalone), su propia base y el puerto ${puerto}; ${REPETICIONES} repeticiones por corrida y ${veces} corridas. La cifra es la mediana de los p95 de las corridas.`,
          "",
          "### Las pantallas del armazón de F0, repetidas en esta máquina",
          "",
          "| Pantalla | Personas a la vez | Mediana | p95 | p95 de cada corrida (ms) |",
          "| --- | --- | --- | --- | --- |",
          ...filasF0,
          "",
          "### Una respuesta desde caché (ejecutar un dataset publicado, política por duración)",
          "",
          "| Filas | Personas a la vez | Mediana | p95 | p95 de cada corrida (ms) |",
          "| --- | --- | --- | --- | --- |",
          ...filasCache,
          ...filasSimultaneas,
          "",
          `### La grilla con ${FILAS_GRILLA} filas (Chromium, escritorio)`,
          "",
          ...tablaGrilla(grilla),
          "",
          `### La misma grilla con el procesador del navegador ${LENTITUD} veces más lento (dato, no criterio)`,
          "",
          "Un portátil modesto o un teléfono tiene menos procesador que este equipo: con el procesador frenado se ve qué margen hay.",
          "",
          ...tablaGrilla(grillaLenta),
          "",
          ...juicios,
          avisoDeCarga(maquina),
          "",
        ].join("\n"),
      );
    } finally {
      await navegador.close();
    }
  } finally {
    servidor?.kill("SIGTERM");
    if (fuenteCreada) await borrarFuente(fuente);
    await rm(archivos, { recursive: true, force: true });
    await base.borrar();
  }
}

await main();
