/**
 * Brings up the app for the walkthroughs: creates a new database, applies the migrations and starts the
 * already built app (`pnpm build` first). It stays running until Playwright stops it.
 *
 * It starts the Next `standalone` output, the same one that is deployed, and not `next start`, which with
 * that output is not the path that runs in an installation.
 *
 * With the `correo` argument it brings up the second installation, the one with email configured. With
 * `conectores`, the third: before the app it loads `conectores-de-prueba.ts`, which leaves the fake connector
 * as the only connector of the process, and `herramientas-de-prueba.ts`, which leaves the made-up agent
 * tools. The usual one loads first `origen-de-imagenes.ts`, which leaves the image network with only the
 * walkthroughs' foreign origin (ADR 0212). With `serverless`, the serverless mode one (needs the tests' S3
 * service). With `https`, the one configured with an https address, and with `serverless-https`, the
 * serverless mode one configured that way. With `proveedor`, the one with an identity provider configured.
 *
 * While it runs it holds the turn of its database in Postgres: another run that shares it cannot drop it, it
 * fails and says so. It exits, with its app, when Playwright stops it or if Playwright dies.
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
  FLOWS_DESKTOP,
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
  escritorio: FLOWS_DESKTOP,
};
const which = INSTANCES[process.argv[2] ?? ""] ?? FLOWS;

async function createFreshDatabase(): Promise<void> {
  // The read roles belong to the server, not to the database: before dropping it, those the earlier
  // run left in it are deleted (if it was cut without closing), or they would be left without an
  // owner or a name.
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
 * Builds a harness of `e2e/` (`conectores-de-prueba`, `origen-de-imagenes`) into a single
 * JavaScript file, with what it uses inside: Node does not load the TypeScript of the repo packages
 * directly. Returns the option that loads it before the app.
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
    // Some dependencies use `require`, which an ESM module does not bring.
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
    // It is the test app: there is nothing of its own to keep, and that way it is never left
    // listening.
    app.kill("SIGKILL");
    await salio;
  }
  for (const dir of temporales) await rm(dir, { recursive: true, force: true });
  process.exit(code);
}
process.on("SIGTERM", () => void stop(0));
process.on("SIGINT", () => void stop(0));
// Playwright leaves the input of each server open while it lives: if it is killed without warning,
// it closes. It is only looked at if it is a pipe; from a terminal or without input it says
// nothing.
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
  // The standalone output does not bring the static files: they are copied beside it, as on
  // deploying.
  await cp(".next/static", ".next/standalone/apps/web/.next/static", { recursive: true });
  // The harnesses go in their own folder: the files one belongs to the app.
  const harnesses = [
    ...(which.testConnectors ? ["conectores-de-prueba", "herramientas-de-prueba"] : []),
    ...(which.testImageOrigin ? ["origen-de-imagenes"] : []),
    ...(which.oidc || which.desktop ? ["google-de-prueba"] : []),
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
  // The turn is released when the process exits: until then this does not finish.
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
