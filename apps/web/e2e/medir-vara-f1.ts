/**
 * Medición de la vara para F1 (tarea 21, ADR 0124): lo que se mide contra la app ya construida.
 * No es una prueba: levanta la app como `medir-vara.ts` (F0) y escribe tablas en Markdown para
 * el registro interno. El costo del motor sin caché va aparte (`medir-motor.ts`).
 *
 *   pnpm --filter @mixto/web build
 *   lockf -k ~/.mixto/ci-local.turno pnpm --filter @mixto/web medir:vara
 *
 * Mide, en una app con una sola instancia, su propia base y un puerto libre (nunca los de los
 * recorridos):
 *   1. las pantallas del armazón de F0, otra vez, para tener "el F0 de hoy" en esta máquina;
 *   2. una respuesta desde la caché, por la ruta de ejecutar un dataset publicado: mediana y p95 en
 *      100, 1.000 y 100.000 filas, con una persona, y con 10 y 100 a la vez como dato;
 *   3. la grilla del editor con 100.000 filas, en Chromium: tiempo hasta las primeras filas, la tarea
 *      más larga mientras llegan y se dibujan, los cuadros al desplazarse y las filas en el árbol.
 *
 * Cada medición se repite en `MEDIR_CORRIDAS` corridas (3 por omisión) y la cifra que se anota es la
 * mediana de los p95 de las corridas. Las reglas con que se juzga están en el documento y aquí
 * arriba de cada constante.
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

/** `MEDIR_REPETICIONES` baja las repeticiones para depurar el guion; las cifras anotadas usan 100. */
const REPETICIONES = Number(process.env.MEDIR_REPETICIONES ?? "100");

/** Umbrales del plan (el registro interno, "Velocidad") y las reglas de "sin trabarse" (ADR 0124). */
const UMBRAL_CACHE_P95_MS = 100;
/** El tamaño con que se juzga la respuesta desde caché; los demás son dato. */
const FILAS_DEL_CRITERIO = 1000;
const FILAS_GRILLA = 100_000;
/** Cuántas veces se frena el procesador en la medición de la grilla que se da como dato. */
const LENTITUD = 4;
/** Dos cuadros a 60 Hz: más que eso se nota al desplazarse. */
const UMBRAL_CUADRO_P95_MS = 33;
/** Responder a la persona en menos de 100 ms: ninguna tarea del navegador pasa de esto. */
const UMBRAL_TAREA_MS = 100;
/** Las filas que la grilla pinta como mucho, con 100.000 cargadas. */
const UMBRAL_FILAS_EN_EL_ARBOL = 200;

const TAMANOS_CACHE = [100, FILAS_DEL_CRITERIO, FILAS_GRILLA] as const;

const API = `/api/w/${ESPACIO.direccion}`;

interface Pagina {
  readonly nombre: string;
  readonly ruta: string;
  readonly cabeceras: Record<string, string>;
}

/** Lo que mide la página al recibir y dibujar las filas, y al desplazarse. */
interface MedidaGrilla {
  readonly primerasFilasMs: number;
  readonly todasMs: number;
  readonly tareaMasLargaLlegadaMs: number;
  readonly tareasLargasLlegada: number;
  readonly tareaMasLargaDesplazandoMs: number;
  readonly cuadrosMs: readonly number[];
  readonly filasMaximasEnElArbol: number;
  /** Lo que pesa la respuesta de la ruta de ejecutar, en bytes. */
  readonly bytesDeLaRespuesta: number;
}

/**
 * Lo que corre dentro de la página va como texto: `tsx` agrega ayudas a las funciones que se pasan
 * a `page.evaluate` (`__name`) y la página no las tiene.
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

/** El control del observador: una tarea larga a propósito tiene que aparecer, o no se mide nada. */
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
 * Desplazarse: un cuadro tras otro, 50 filas por cuadro (un tirón fuerte) de punta a punta, luego
 * saltos grandes y vaivenes. Se anota el tiempo entre un cuadro y el siguiente y las filas que hay en
 * el árbol en cada uno.
 */
const DESPLAZAR = `async (desde) => {
  const m = window.__m;
  const vista = document.querySelector('[aria-label="Resultados de la consulta"]');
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
 * `lentitud` frena el procesador del navegador esa cantidad de veces (dato, no criterio): una máquina
 * rápida esconde las tareas largas que un portátil modesto sí tendría.
 */
async function medirGrilla(page: Page, dataset: string, lentitud = 1): Promise<MedidaGrilla> {
  if (lentitud > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: lentitud });
  }
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  const boton = page.getByRole("button", { name: "Ejecutar", exact: true });
  await boton.waitFor({ state: "visible" });
  await page.evaluate(`(${OBSERVAR})(${FILAS_GRILLA})`);
  const vistas = (await page.evaluate(`(${TAREA_DE_CONTROL})()`)) as number;
  if (vistas < 1)
    throw new Error("el observador de tareas largas no vio la tarea de control: no se puede medir");
  await page.evaluate(`(${MARCAR_INICIO})()`);
  const respuesta = page.waitForResponse((r) => r.url().includes(`${API}/queries/run`));
  await boton.click();
  // Con función y no con texto: la política de contenido de la app no deja evaluar texto ahí.
  await page.waitForFunction(
    () => (window as unknown as { __m: { todas: number | null } }).__m.todas !== null,
    null,
    { timeout: 180_000 },
  );
  // Un respiro para que lleguen las tareas que siguen a dibujar (el navegador las avisa tarde).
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

/** Suma las repeticiones de una corrida a la lista de corridas de su medición. */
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
    // La salida standalone no trae los archivos estáticos: se copian a su lado, como al desplegar.
    await cp(".next/static", ".next/standalone/apps/web/.next/static", { recursive: true });
    servidor = spawn(process.execPath, [".next/standalone/apps/web/server.js"], {
      stdio: "ignore",
      env: {
        ...process.env,
        ...appEnvironment(archivos),
        DATABASE_URL: base.url,
        APP_URL: url,
        // El techo de filas de la instalación, el de fábrica: los recorridos lo bajan a 20.
        QUERY_MAX_ROWS: "100000",
        // La fuente de la medición vive en el mismo Postgres de la instalación: sin esto, las
        // conexiones no llegan a él (ADR 0121).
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

      // Los datos: tablas de ocho columnas con datos inventados.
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

      // Lo que se mide.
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

      // La primera llamada llena la caché; las siguientes tienen que salir de ella. Se comprueba:
      // una cifra de la fuente no es una cifra de caché.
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
