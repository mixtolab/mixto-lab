import type { ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import {
  ADMIN_DATABASE_URL,
  appEnvironment,
  FLOWS_BOOT,
  FLOWS_OIDC_CLIENT_ID,
  FLOWS_OIDC_CLIENT_SECRET,
  FLOWS_OIDC_ISSUER,
  flowsDatabaseUrl,
} from "./env";
import { expect, test } from "./fixtures";
import { lanzarApp } from "./lanzar";

/**
 * Un error de consulta que nadie atrapa no imprime el token de la sesión (ADR 0123).
 *
 * Se arranca la salida `standalone` de verdad, la que se despliega, y se lee todo lo que imprime,
 * la salida estándar y la de error. La tabla de sesiones queda con candado mientras dura cada
 * pedido y la app espera cada consulta 1 segundo: la lectura de la sesión vence y falla con el
 * token entre sus valores. El candado se suelta recién cuando llegó la respuesta, así que la falla
 * no depende de quién llega primero. Se provoca en una página, en una ruta y en una acción, que
 * no atrapan el error y lo dejan a Next; y en una ruta que sí lo atrapa y lo escribe en el
 * registro de la app, que tiene que salir una sola vez y sin envolver.
 *
 * Cada caso mira también lo que sí tiene que salir (el 500 y la línea tapada de ese error): si un
 * día alguien atrapa el error en esa ruta, el recorrido no pasa sin probar nada.
 */

// Todo inventado.
const TOKEN = "token-de-sesion-inventado-recorrido-4205";
const PASSWORD_TYPED = "contrasena-escrita-inventada-4206";
const USER_ID = "0193a000-0000-7000-8000-000000004201";
const ACCOUNT_ID = "0193a000-0000-7000-8000-000000004202";
const SESSION_ID = "0193a000-0000-7000-8000-000000004203";
/** El nombre de la cookie de sesión de una instalación servida por http (ADR 0058). */
const SESSION_COOKIE = "mixto.session_token";

const env = appEnvironment("", FLOWS_BOOT);
const AUTH_SECRET = env.AUTH_SECRET ?? "";

/** La cookie de sesión firmada como la firma la librería de sesiones: `token.firma`, en base64. */
function signedSessionCookie(): string {
  const signature = createHmac("sha256", AUTH_SECRET).update(TOKEN).digest("base64");
  return encodeURIComponent(`${TOKEN}.${signature}`);
}

let filesDir = "";
let app: ChildProcess | null = null;
let output = "";
let exited: Promise<number | null> = Promise.resolve(null);

async function freshDatabase(): Promise<void> {
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const name = sql.identifier(FLOWS_BOOT.databaseName);
    await admin.execute(sql`drop database if exists ${name} with (force)`);
    await admin.execute(sql`create database ${name}`);
  } finally {
    await closeDatabase(admin);
  }
  const db = createDatabase(flowsDatabaseUrl(FLOWS_BOOT), { poolMax: 2 });
  try {
    await runMigrations(db);
    await db.execute(
      sql`insert into "user" (id, name, email) values (${USER_ID}, 'Persona Inventada', 'persona@ejemplo.test')`,
    );
    // Con una contraseña guardada, la cuenta ofrece volver a identificarse con ella (ADR 0117).
    await db.execute(
      sql`insert into account (id, user_id, provider_id, account_id, password)
          values (${ACCOUNT_ID}, ${USER_ID}, 'credential', ${USER_ID}, 'transformada-inventada')`,
    );
    await db.execute(
      sql`insert into session (id, user_id, token, expires_at)
          values (${SESSION_ID}, ${USER_ID}, ${TOKEN}, now() + interval '1 day')`,
    );
  } finally {
    await closeDatabase(db);
  }
}

/** Espera a que atienda; si muere antes, lo dice con lo que imprimió. */
async function untilServing(): Promise<void> {
  let alive = true;
  void exited.then(() => {
    alive = false;
  });
  while (alive) {
    try {
      await fetch(`${FLOWS_BOOT.url}/api/health`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`la app no arrancó:\n${output}`);
}

/**
 * Corre `work` con la tabla de sesiones con candado, y lo suelta cuando `work` termina. Toda
 * lectura de la sesión que llegue mientras tanto espera, vence su plazo y falla.
 */
async function withSessionsLocked<T>(work: () => Promise<T>): Promise<T> {
  const db = createDatabase(flowsDatabaseUrl(FLOWS_BOOT), { poolMax: 1 });
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`lock table "session" in access exclusive mode`);
      return await work();
    });
  } finally {
    await closeDatabase(db);
  }
}

function linesSince(mark: number): string[] {
  return output
    .slice(mark)
    .split("\n")
    .filter((line) => line.trim() !== "");
}

function json(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * La línea que dejó un error de la lectura de la sesión que nadie atrapó: Next la imprimió por la
 * consola, y salió como línea del registro, con la consulta sin sus valores y el plazo vencido.
 */
function uncaughtQueryLine(line: string): boolean {
  const entry = json(line);
  return (
    entry !== null &&
    entry.msg === "console.error" &&
    line.includes("Failed query: ") &&
    line.includes('"database_statement_timeout"')
  );
}

/**
 * Espera a que el error de la lectura de la sesión termine de imprimirse, salga como salga: el
 * motivo del plazo vencido va en su causa, después de la consulta y sus valores, tanto en la línea
 * del registro como en el error crudo. Después mira que no se filtró nada y, al final, que salió
 * como línea del registro: así, sin el arreglo, la prueba falla diciendo qué se filtró.
 */
async function expectUncaughtErrorPrintedSafely(mark: number): Promise<void> {
  await expect.poll(() => output.slice(mark).includes("database_statement_timeout")).toBe(true);
  expectNothingLeaked();
  expect(linesSince(mark).some(uncaughtQueryLine)).toBe(true);
}

/** Lo que vale para todo lo que imprimió el proceso hasta ahora. */
function expectNothingLeaked(): void {
  expect(output).not.toContain(TOKEN);
  expect(output).not.toContain(PASSWORD_TYPED);
  expect(output).not.toMatch(/\bparams\b/);
  // Desde que arrancó la app, ningún error sale crudo: ni su consulta ni su traza fuera del registro.
  const started = output.indexOf('"msg":"app.start"');
  expect(started).toBeGreaterThanOrEqual(0);
  for (const line of linesSince(started)) {
    if (json(line) !== null) continue;
    expect(line).not.toContain("Failed query");
    expect(line).not.toMatch(/^\s+at /);
  }
}

test.beforeAll(async () => {
  await freshDatabase();
  filesDir = await mkdtemp(join(tmpdir(), "mixto-error-sin-atrapar-"));
  output = "";
  app = lanzarApp({
    ...process.env,
    ...appEnvironment(filesDir, FLOWS_BOOT),
    RUN_MODE: "server",
    CACHE_DRIVER: "postgres",
    FILES_DRIVER: "disk",
    FILES_DIR: filesDir,
    PORT: String(FLOWS_BOOT.port),
    HOSTNAME: "localhost",
    // `info`: así sale `app.start`, que marca desde dónde la consola ya pasa por el registro.
    LOG_LEVEL: "info",
    DATABASE_QUERY_TIMEOUT_SECONDS: "1",
    // Con proveedor, para la ruta que vuelve a identificarse con él. Nadie lo llega a llamar: la
    // ruta lee la sesión antes.
    OIDC_ISSUER: FLOWS_OIDC_ISSUER,
    OIDC_CLIENT_ID: FLOWS_OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET: FLOWS_OIDC_CLIENT_SECRET,
  });
  app.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  app.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const running = app;
  exited = new Promise((resolve) => running.on("exit", (code) => resolve(code)));
  await untilServing();
});

test.afterAll(async () => {
  app?.kill("SIGTERM");
  await exited;
  await rm(filesDir, { recursive: true, force: true });
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    await admin.execute(
      sql`drop database if exists ${sql.identifier(FLOWS_BOOT.databaseName)} with (force)`,
    );
  } finally {
    await closeDatabase(admin);
  }
});

test("una página que lee la sesión: el error sale tapado, sin el token", async () => {
  const mark = output.length;
  const status = await withSessionsLocked(async () => {
    const response = await fetch(`${FLOWS_BOOT.url}/account`, {
      headers: { cookie: `${SESSION_COOKIE}=${signedSessionCookie()}` },
    });
    await response.arrayBuffer();
    return response.status;
  });
  expect(status).toBe(500);
  await expectUncaughtErrorPrintedSafely(mark);
});

test("una ruta que lee la sesión y no atrapa el error: sale tapado, sin el token", async () => {
  const mark = output.length;
  const status = await withSessionsLocked(async () => {
    const response = await fetch(`${FLOWS_BOOT.url}/api/auth/oidc/start`, {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie: `${SESSION_COOKIE}=${signedSessionCookie()}`,
        origin: FLOWS_BOOT.appUrl,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ purpose: "reauth", next: "/account" }).toString(),
    });
    await response.arrayBuffer();
    return response.status;
  });
  expect(status).toBe(500);
  await expectUncaughtErrorPrintedSafely(mark);
});

test("una acción del servidor que lee la sesión: el error sale tapado, sin el token", async ({
  page,
}) => {
  await page.context().addCookies([
    {
      name: SESSION_COOKIE,
      value: signedSessionCookie(),
      url: FLOWS_BOOT.url,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`${FLOWS_BOOT.url}/account`);
  const password = page.locator("#account-identify-password");
  await expect(password).toBeVisible();
  await password.fill(PASSWORD_TYPED);
  const form = page.locator("form", { has: password });
  const mark = output.length;
  const status = await withSessionsLocked(async () => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/account",
      ),
      form.locator('button[type="submit"]').click(),
    ]);
    return response.status();
  });
  expect(status).toBe(500);
  await expectUncaughtErrorPrintedSafely(mark);
});

test("una ruta que atrapa el error: su línea del registro sale una vez y sin envolver", async () => {
  const mark = output.length;
  const status = await withSessionsLocked(async () => {
    const response = await fetch(`${FLOWS_BOOT.url}/api/w/espacio-inventado/connections`, {
      headers: { cookie: `${SESSION_COOKIE}=${signedSessionCookie()}` },
    });
    await response.arrayBuffer();
    return response.status;
  });
  expect(status).toBe(500);
  const failed = (): string[] =>
    linesSince(mark).filter((line) => json(line)?.msg === "api.failed");
  await expect.poll(() => failed().length).toBe(1);
  const [line] = failed();
  expect(line?.startsWith('{"time":')).toBe(true);
  expect(line).toContain("Failed query: ");
  // La consola cambiada no la volvió a envolver: ninguna línea suya la trae adentro.
  for (const other of linesSince(mark)) {
    const msg = json(other)?.msg;
    if (typeof msg === "string" && msg.startsWith("console.")) {
      expect(other).not.toContain("api.failed");
    }
  }
  expectNothingLeaked();
});
