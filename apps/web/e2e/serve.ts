/**
 * Levanta la app para los recorridos: crea una base nueva, aplica las migraciones y arranca la
 * app ya construida (`pnpm build` antes). Se queda corriendo hasta que Playwright la detenga.
 *
 * Arranca la salida `standalone` de Next, la misma que se despliega, y no `next start`, que con
 * esa salida no es el camino que corre en una instalación.
 *
 * Con el argumento `correo` levanta la segunda instalación, la que tiene correo configurado. Con
 * `conectores`, la tercera: antes que la app carga `conectores-de-prueba.ts`, que deja el conector
 * de mentira como único conector del proceso, y `herramientas-de-prueba.ts`, que deja las
 * herramientas de agente inventadas. La de siempre carga antes `origen-de-imagenes.ts`,
 * que deja la red de imágenes con solo el origen ajeno de los recorridos (ADR 0212). Con `serverless`, la de modo serverless (necesita
 * el servicio S3 de las pruebas). Con `https`, la que se configura con una dirección https, y con
 * `serverless-https`, la de modo serverless configurada así. Con `proveedor`, la que tiene un
 * proveedor de identidad configurado.
 *
 * Mientras corre tiene el turno de su base en el Postgres: otra corrida que lo comparta no la puede
 * borrar, falla y lo dice. Sale, con su app, cuando Playwright la detiene o si Playwright muere.
 */
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fstatSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import { build } from "esbuild";
import {
  ADMIN_DATABASE_URL,
  appEnvironment,
  FLOWS,
  FLOWS_HTTPS,
  FLOWS_SERVERLESS,
  FLOWS_SERVERLESS_HTTPS,
  FLOWS_WITH_MAIL,
  FLOWS_WITH_OIDC,
  FLOWS_WITH_TEST_CONNECTORS,
  type FlowsInstance,
  flowsDatabaseUrl,
} from "./env";
import { lanzarApp } from "./lanzar";
import { dropReaderStores } from "./limpieza";
import { conTurno, PLAZO_DEL_TURNO } from "./verificar/turno";

const INSTANCES: Record<string, FlowsInstance> = {
  correo: FLOWS_WITH_MAIL,
  conectores: FLOWS_WITH_TEST_CONNECTORS,
  serverless: FLOWS_SERVERLESS,
  https: FLOWS_HTTPS,
  "serverless-https": FLOWS_SERVERLESS_HTTPS,
  proveedor: FLOWS_WITH_OIDC,
};
const which = INSTANCES[process.argv[2] ?? ""] ?? FLOWS;

async function createFreshDatabase(): Promise<void> {
  // Los roles de lectura son del servidor, no de la base: antes de borrarla se borran los que la
  // corrida anterior dejó en ella (si se cortó sin cerrar), o quedarían sin dueño ni nombre.
  await dropReaderStores(which);
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const name = sql.identifier(which.databaseName);
    await admin.execute(sql`drop database if exists ${name} with (force)`);
    await admin.execute(sql`create database ${name}`);
  } finally {
    await closeDatabase(admin);
  }
  const fresh = createDatabase(flowsDatabaseUrl(which), { poolMax: 2 });
  try {
    await runMigrations(fresh);
  } finally {
    await closeDatabase(fresh);
  }
}

/**
 * Arma un arnés de `e2e/` (`conectores-de-prueba`, `origen-de-imagenes`) en un solo archivo de
 * JavaScript, con lo que usa adentro: Node no carga directo el TypeScript de los paquetes del
 * repo. Devuelve la opción que lo carga antes que la app.
 */
async function preloadOf(dir: string, name: string): Promise<string[]> {
  const outfile = join(dir, `${name}.mjs`);
  await build({
    entryPoints: [`e2e/${name}.ts`],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    logLevel: "warning",
    // Algunas dependencias usan `require`, que un módulo ESM no trae.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  return ["--import", pathToFileURL(outfile).href];
}

let app: ChildProcess | null = null;
const temporales: string[] = [];

let stopping = false;
async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (app && app.exitCode === null && app.signalCode === null) {
    const salio = once(app, "exit");
    // Es la app de prueba: no hay nada suyo que guardar, y así nunca queda escuchando.
    app.kill("SIGKILL");
    await salio;
  }
  for (const dir of temporales) await rm(dir, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGTERM", () => void stop(0));
process.on("SIGINT", () => void stop(0));
// Playwright deja abierta la entrada de cada servidor mientras vive: si lo matan sin aviso, se
// cierra. Solo se mira si es un tubo; desde una terminal o sin entrada no dice nada.
const entrada = fstatSync(0);
if (entrada.isFIFO() || entrada.isSocket()) {
  process.stdin.on("end", () => void stop(0));
  process.stdin.resume();
}

async function temporal(prefijo: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefijo));
  temporales.push(dir);
  return dir;
}

async function servir(): Promise<never> {
  await createFreshDatabase();
  const filesDir = await temporal("mixto-recorridos-");
  // La salida standalone no trae los archivos estáticos: se copian a su lado, como al desplegar.
  await cp(".next/static", ".next/standalone/apps/web/.next/static", { recursive: true });
  // Los arneses van en su propia carpeta: la de archivos es de la app.
  const harnesses = [
    ...(which.testConnectors ? ["conectores-de-prueba", "herramientas-de-prueba"] : []),
    ...(which.testImageOrigin ? ["origen-de-imagenes"] : []),
  ];
  const preloadDir = harnesses.length > 0 ? await temporal("mixto-arneses-") : null;
  const preload: string[] = [];
  for (const name of harnesses)
    if (preloadDir) preload.push(...(await preloadOf(preloadDir, name)));
  app = lanzarApp(
    {
      ...process.env,
      ...appEnvironment(filesDir, which),
      PORT: String(which.port),
      HOSTNAME: "localhost",
    },
    { salida: "inherit", preload },
  );
  app.on("exit", (code) => void stop(code ?? 1));
  // El turno se suelta al salir el proceso: hasta entonces esto no termina.
  return new Promise<never>(() => {});
}

try {
  await conTurno(
    ADMIN_DATABASE_URL,
    `recorridos:${which.databaseName}`,
    servir,
    PLAZO_DEL_TURNO,
    `otra corrida de los recorridos usa la base ${which.databaseName} de este Postgres: cada corrida a la vez pide el suyo (FLOWS_ADMIN_DATABASE_URL)`,
  );
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  await stop(1);
}
