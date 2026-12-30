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
 * A query error nobody catches does not print the session token (ADR 0123).
 *
 * The real `standalone` output, the one that is deployed, is started, and everything it prints is
 * read, standard output and error output. The sessions table is left locked while each request
 * lasts and the app waits 1 second for each query: the session read expires and fails with the
 * token among its values. The lock is released only when the response has arrived, so the failure
 * does not depend on who arrives first. It is provoked on a page, on a route and on an action,
 * which do not catch the error and leave it to Next; and on a route that does catch it and writes
 * it to the app log, where it has to come out only once and unwrapped.
 *
 * Each case also looks at what does have to come out (the 500 and the masked line of that error):
 * if someday someone catches the error on that route, the walkthrough does not pass without testing
 * anything.
 */

// All made up.
const TOKEN = "token-de-sesion-inventado-recorrido-4205";
const PASSWORD_TYPED = "contrasena-escrita-inventada-4206";
const USER_ID = "0193a000-0000-7000-8000-000000004201";
const ACCOUNT_ID = "0193a000-0000-7000-8000-000000004202";
const SESSION_ID = "0193a000-0000-7000-8000-000000004203";
/** The name of the session cookie of an installation served over http (ADR 0058). */
const SESSION_COOKIE = "mixto.session_token";

const env = appEnvironment("", FLOWS_BOOT);
const AUTH_SECRET = env.AUTH_SECRET ?? "";

/** The session cookie signed as the session library signs it: `token.signature`, in base64. */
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
    // With a password saved, the account offers to authenticate again with it (ADR 0117).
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

/** Waits for it to serve; if it dies first, says so with what it printed. */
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
 * Runs `work` with the sessions table locked, and releases it when `work` finishes. Every session
 * read that arrives meanwhile waits, its deadline expires and it fails.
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
 * The line an uncaught session read error left: Next printed it to the console, and it came out as
 * a log line, with the query without its values and the expired deadline.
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
 * Waits for the session read error to finish printing, however it comes out: the reason of the
 * expired deadline goes in its cause, after the query and its values, both in the log line and in
 * the raw error. Afterwards it checks that nothing leaked and, at the end, that it came out as a
 * log line: that way, without the fix, the test fails saying what leaked.
 */
async function expectUncaughtErrorPrintedSafely(mark: number): Promise<void> {
  await expect.poll(() => output.slice(mark).includes("database_statement_timeout")).toBe(true);
  expectNothingLeaked();
  expect(linesSince(mark).some(uncaughtQueryLine)).toBe(true);
}

/** What holds for everything the process has printed so far. */
function expectNothingLeaked(): void {
  expect(output).not.toContain(TOKEN);
  expect(output).not.toContain(PASSWORD_TYPED);
  expect(output).not.toMatch(/\bparams\b/);
  // Since the app started, no error comes out raw: neither its query nor its trace outside the log.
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
    // `info`: that way `app.start` comes out, which marks from where on the console already goes
    // through the log.
    LOG_LEVEL: "info",
    DATABASE_QUERY_TIMEOUT_SECONDS: "1",
    // With a provider, for the route that authenticates again with it. Nobody gets to call it: the
    // route reads the session first.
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
  // The swapped console did not wrap it again: no line of the app carries it inside.
  for (const other of linesSince(mark)) {
    const msg = json(other)?.msg;
    if (typeof msg === "string" && msg.startsWith("console.")) {
      expect(other).not.toContain("api.failed");
    }
  }
  expectNothingLeaked();
});
