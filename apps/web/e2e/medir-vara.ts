/**
 * Measurement of the bar for F0 (task 16). It is not a test: it brings up the app like the
 * walkthroughs, measures what F0 can already measure and writes a Markdown table for the internal
 * record.
 *
 *   pnpm --filter @mixto/web build && pnpm --filter @mixto/web medir
 *
 * It measures: startup, time of the screens with one person and with many at once (the people
 * figures come from the size goals), weight of the home screen, the heartbeat task and the contrast
 * of the factory theme.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { factoryTheme, SIZE_TARGETS } from "@mixto/core";
import { chromium } from "@playwright/test";
import { appEnvironment, FLOWS_PORT, FLOWS_URL } from "./env";
import { completarPrimerArranque, ESPACIO } from "./helpers";

const TICK_SECRET = appEnvironment("").TICK_SECRET ?? "";
const REPETICIONES = 100;

function percentil(valores: number[], p: number): number {
  const orden = [...valores].sort((a, b) => a - b);
  const indice = Math.min(orden.length - 1, Math.ceil((p / 100) * orden.length) - 1);
  return orden[Math.max(0, indice)] ?? 0;
}

const ms = (n: number) => `${n.toFixed(1)} ms`;

async function esperar(url: string, limiteMs: number): Promise<void> {
  const desde = Date.now();
  while (Date.now() - desde < limiteMs) {
    try {
      const r = await fetch(url, { redirect: "manual" });
      if (r.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`La app no respondió en ${limiteMs} ms`);
}

async function tiempo(url: string, cabeceras: Record<string, string>): Promise<number> {
  const inicio = performance.now();
  const r = await fetch(url, { headers: cabeceras, redirect: "manual" });
  await r.arrayBuffer();
  if (r.status !== 200) throw new Error(`${url} respondió ${r.status}`);
  return performance.now() - inicio;
}

function luminancia(hex: string): number {
  const h = hex.slice(1);
  const completo = h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6);
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(completo.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contraste(a: string, b: string): number {
  const [claro, oscuro] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return ((claro ?? 0) + 0.05) / ((oscuro ?? 0) + 0.05);
}

const PARES = [
  ["foreground", "background"],
  ["surfaceForeground", "surface"],
  ["mutedForeground", "muted"],
  ["primaryForeground", "primary"],
  ["accentForeground", "accent"],
  ["dangerForeground", "danger"],
] as const;

async function main(): Promise<void> {
  const inicioArranque = performance.now();
  // Without processes in between, so the close notice reaches `serve.ts` and it deletes what is its
  // own; and with the input on a pipe, so it also exits if this measurement is cut.
  const servidor: ChildProcess = spawn(process.execPath, ["--import", "tsx", "e2e/serve.ts"], {
    stdio: ["pipe", "ignore", "ignore"],
    env: { ...process.env, PORT: String(FLOWS_PORT) },
  });
  try {
    await esperar(`${FLOWS_URL}/login`, 120_000);
    const arranque = performance.now() - inicioArranque;

    const navegador = await chromium.launch(
      process.env.FLOWS_CHROMIUM_PATH ? { executablePath: process.env.FLOWS_CHROMIUM_PATH } : {},
    );
    const contexto = await navegador.newContext({ baseURL: FLOWS_URL, locale: "es-ES" });
    const pagina = await contexto.newPage();
    await completarPrimerArranque(pagina);
    const cookies = (await contexto.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    const cabeceras = { cookie: cookies };

    // Weight of the home screen, uncompressed, by resource type.
    const pesos = new Map<string, number>();
    const medida = await contexto.newPage();
    medida.on("response", async (r) => {
      try {
        const tipo = r.request().resourceType();
        pesos.set(tipo, (pesos.get(tipo) ?? 0) + (await r.body()).length);
      } catch {
        // A response that was cut on navigating does not count.
      }
    });
    await medida.goto(`/w/${ESPACIO.direccion}`, { waitUntil: "networkidle" });
    const inicioVisible = await medida.evaluate(
      () => performance.getEntriesByType("navigation")[0]?.toJSON().domContentLoadedEventEnd ?? 0,
    );
    await navegador.close();

    const pantallas = [
      ["Entrar (pública)", "/login", {}],
      ["Inicio del espacio", `/w/${ESPACIO.direccion}`, cabeceras],
      ["Miembros", `/w/${ESPACIO.direccion}/settings/members`, cabeceras],
      ["Auditoría", `/w/${ESPACIO.direccion}/settings/audit`, cabeceras],
    ] as const;

    const filas: string[] = [];
    for (const [nombre, ruta, cab] of pantallas) {
      await tiempo(`${FLOWS_URL}${ruta}`, cab);
      const tiempos: number[] = [];
      for (let i = 0; i < REPETICIONES; i += 1)
        tiempos.push(await tiempo(`${FLOWS_URL}${ruta}`, cab));
      filas.push(
        `| ${nombre} | 1 | ${ms(percentil(tiempos, 50))} | ${ms(percentil(tiempos, 95))} |`,
      );
    }

    const simultaneas: string[] = [];
    for (const talla of ["small", "medium"] as const) {
      const personas = SIZE_TARGETS[talla].concurrentUsers;
      const tiempos: number[] = [];
      for (let ronda = 0; ronda < 5; ronda += 1) {
        const lote = await Promise.all(
          Array.from({ length: personas }, () =>
            tiempo(`${FLOWS_URL}/w/${ESPACIO.direccion}`, cabeceras),
          ),
        );
        tiempos.push(...lote);
      }
      simultaneas.push(
        `| Inicio del espacio | ${personas} (talla ${talla === "small" ? "chica" : "mediana"}) | ${ms(percentil(tiempos, 50))} | ${ms(percentil(tiempos, 95))} |`,
      );
    }

    const tareas: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const inicio = performance.now();
      const r = await fetch(`${FLOWS_URL}/api/internal/tick`, {
        method: "POST",
        headers: { authorization: `Bearer ${TICK_SECRET}` },
      });
      await r.arrayBuffer();
      if (r.status !== 200) throw new Error(`tick respondió ${r.status}`);
      tareas.push(performance.now() - inicio);
    }

    const contrastes: string[] = [];
    for (const variante of ["light", "dark"] as const) {
      for (const [texto, fondo] of PARES) {
        const t = factoryTheme[variante][texto];
        const f = factoryTheme[variante][fondo];
        if (!t.startsWith("#") || !f.startsWith("#")) continue;
        const razon = contraste(t, f);
        contrastes.push(
          `| ${variante === "light" ? "Claro" : "Oscuro"} | ${texto} sobre ${fondo} | ${razon.toFixed(2)} | ${razon >= 4.5 ? "sí" : "no"} |`,
        );
      }
    }

    const total = [...pesos.values()].reduce((a, b) => a + b, 0);
    const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
    const salida = [
      `Arranque hasta que la app responde (migraciones incluidas): ${ms(arranque)}`,
      "",
      "| Pantalla | Personas a la vez | Mediana | Percentil 95 |",
      "| --- | --- | --- | --- |",
      ...filas,
      ...simultaneas,
      "",
      `Tarea de latido (POST al punto de entrada), 20 llamadas: mediana ${ms(percentil(tareas, 50))}, percentil 95 ${ms(percentil(tareas, 95))}`,
      "",
      `Peso del inicio del espacio, sin comprimir: ${kb(total)} en total (${[...pesos]
        .map(([tipo, n]) => `${tipo} ${kb(n)}`)
        .join(
          ", ",
        )}). Documento listo para usar a los ${inicioVisible.toFixed(0)} ms en este equipo.`,
      "",
      "| Modo | Par | Razón de contraste | Cumple 4,5 |",
      "| --- | --- | --- | --- |",
      ...contrastes,
    ];
    process.stdout.write(`${salida.join("\n")}\n`);
  } finally {
    servidor.kill("SIGTERM");
  }
}

await main();
