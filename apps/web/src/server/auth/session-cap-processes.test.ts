/**
 * El tope de sesiones por cuenta con dos entradas a la vez desde dos procesos (ADR 0112),
 * contra una base real. Cada proceso es una app aparte, con su propio pool: nada en memoria los
 * pone en fila, solo la base.
 *
 * Para que las dos entradas coincidan de verdad, y no por suerte del reloj (ADR 0092), la prueba
 * tiene tomada una sesión de la cuenta mientras los dos procesos entran: los dos escriben su fila y
 * quedan esperando en la activación. Solo cuando la base muestra a los dos esperando, la suelta.
 * Las personas, los correos y las claves son inventados.
 */
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createLogger } from "@mixto/core";
import { type Database, session } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AuthConfig, createAuth } from "./auth";
import { createAuthService, type SignInResult } from "./service";
import { createUserWithPassword, lockSessionsOf } from "./users";

// La contraseña se guarda con un costo chico (ver `./testing/cheap-password-hash`). Los procesos
// hijos usan el código de la app tal cual: leen el costo de lo guardado, así que comprobarla
// también les cuesta poco.
vi.mock("./password-hash", async (importOriginal) =>
  (await import("./testing/cheap-password-hash")).withCheapCost(await importOriginal()),
);

const CONFIG: AuthConfig = {
  APP_URL: "http://localhost:3000",
  AUTH_SECRET: "p".repeat(40),
  CLIENT_IP_HEADER: undefined,
  TRUSTED_PROXIES: [],
  SESSION_MAX_PER_ACCOUNT: 2,
};
const PASSWORD = "una clave de dos procesos 3";
const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "..", "..", "..");

let t: TestDatabase;
let db: Database;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

/** Lo que cada proceso hijo escribe al terminar: el resultado de su entrada y sus cookies. */
interface ChildOutput {
  result: SignInResult;
  setCookie: string[];
}

/** Así empieza la línea con la que el proceso hijo dice cómo le fue. */
const RESULT_MARK = "mixto-test-result ";

/** La línea del resultado en lo que escribió el hijo, o lanza diciendo qué escribió. */
function parseOutput(stdout: string, stderr: string): ChildOutput {
  const line = stdout.split("\n").find((l) => l.startsWith(RESULT_MARK));
  if (line === undefined) throw new Error(`no result from child: ${stdout} ${stderr}`);
  return JSON.parse(line.slice(RESULT_MARK.length)) as ChildOutput;
}

/** Un proceso de Node aparte que arma la autenticación de la app y entra una vez. */
function signInFromAnotherProcess(email: string) {
  const script = [
    `import { createLogger } from "@mixto/core";`,
    `import { closeDatabase, createDatabase } from "@mixto/db";`,
    `import { createAuth } from ${JSON.stringify(pathToFileURL(join(HERE, "auth.ts")).href)};`,
    `import { createAuthService } from ${JSON.stringify(pathToFileURL(join(HERE, "service.ts")).href)};`,
    "const db = createDatabase(process.env.MIXTO_TEST_URL, { poolMax: 2 });",
    `const logger = createLogger({ level: "warn", sink: (line) => process.stderr.write(line + "\\n") });`,
    "const config = JSON.parse(process.env.MIXTO_TEST_CONFIG);",
    "const service = createAuthService(createAuth({ db, config, logger }), db, logger);",
    "const out = await service.signIn(",
    "  { email: process.env.MIXTO_TEST_EMAIL, password: process.env.MIXTO_TEST_PASSWORD },",
    "  new Headers(),",
    ");",
    "const output = { result: out.result, setCookie: out.responseHeaders.getSetCookie() };",
    `process.stdout.write(${JSON.stringify(`\n${RESULT_MARK}`)} + JSON.stringify(output) + "\\n");`,
    "await closeDatabase(db);",
  ].join("\n");
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", script],
    {
      cwd: WEB,
      env: {
        ...process.env,
        MIXTO_TEST_URL: t.url,
        MIXTO_TEST_CONFIG: JSON.stringify(CONFIG),
        MIXTO_TEST_EMAIL: email,
        MIXTO_TEST_PASSWORD: PASSWORD,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const done = new Promise<ChildOutput>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code !== 0) reject(new Error(`child exited with ${String(code)}: ${stderr}`));
      else {
        try {
          resolve(parseOutput(stdout, stderr));
        } catch (error) {
          reject(error);
        }
      }
    });
  });
  done.catch(() => {});
  return { child, done, stderr: () => stderr };
}

/** Lo que el navegador mandaría después de una respuesta de la librería. */
function cookiesAfter(setCookies: string[]): Headers {
  const pairs = setCookies
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

/**
 * Cuántas consultas de esta base esperan un candado para activar una sesión: el turno de la cuenta
 * (la fila de la persona) o sus sesiones. De dos entradas a la vez, una tiene el turno y espera
 * las sesiones, y la otra espera el turno.
 */
async function waitingOnSessions(): Promise<number> {
  const result = await db.execute<{ waiting: number }>(
    sql`select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and (query ilike '%from "session"%for update%'
            or query ilike '%from "user"%for no key update%')`,
  );
  return result.rows[0]?.waiting ?? 0;
}

describe("tope de sesiones por cuenta, desde dos procesos", () => {
  // Arranca dos procesos de Node, que compilan el código de la autenticación al empezar: con el
  // equipo cargado eso pasa de los 5 s de una prueba común. Lo que se espera adentro es un hecho
  // (los dos esperando en la base), no un plazo.
  it("dos entradas a la vez de la misma cuenta no pasan del tope", async () => {
    const service = createAuthService(
      createAuth({ db, config: CONFIG, logger: createLogger({ level: "error" }) }),
      db,
    );
    const person = await createUserWithPassword(db, {
      email: "dos-procesos@example.test",
      name: "Dos Procesos",
      password: PASSWORD,
    });
    const first = await service.signIn({ email: person.email, password: PASSWORD }, new Headers());
    expect(first.result).toMatchObject({ ok: true });
    const [existing] = await db.select().from(session).where(eq(session.userId, person.id));
    if (!existing) throw new Error("no first session");

    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = () => {};
    const reached = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = db.transaction(async (tx) => {
      await lockSessionsOf(tx, person.id);
      locked();
      await held;
    });
    await reached;

    const children = [
      signInFromAnotherProcess(person.email),
      signInFromAnotherProcess(person.email),
    ];
    try {
      await expect
        .poll(waitingOnSessions, { timeout: 45_000 })
        .toBe(2)
        .catch((error: unknown) => {
          // Si los hijos no llegaron, lo que escribieron dice por qué.
          const said = children.map((c) => c.stderr()).join(" | ");
          throw new Error(`${String(error)}; children stderr: ${said}`);
        });
      release();
      await holding;
      const outputs = await Promise.all(children.map((c) => c.done));

      for (const output of outputs) expect(output.result).toEqual({ ok: true, userId: person.id });
      const live = await db
        .select({ id: session.id })
        .from(session)
        .where(and(eq(session.userId, person.id), gt(session.expiresAt, new Date())))
        .orderBy(asc(session.id));
      // Las dos nuevas quedan; la que había, usada hace más tiempo, se cerró para no pasar de dos.
      expect(live).toHaveLength(2);
      expect(live.map((row) => row.id)).not.toContain(existing.id);
      for (const output of outputs) {
        expect((await service.getSession(cookiesAfter(output.setCookie)))?.user.id).toBe(person.id);
      }
    } finally {
      release();
      for (const c of children) c.child.kill("SIGKILL");
      await holding.catch(() => {});
    }
  }, 60_000);
});
