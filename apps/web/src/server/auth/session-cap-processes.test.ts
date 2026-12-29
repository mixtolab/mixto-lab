/**
 * The cap of sessions per account with two sign-ins at once from two processes (ADR 0112), against
 * a real database. Each process is a separate app, with its own pool: nothing in memory puts them
 * in line, only the database.
 *
 * For the two sign-ins to really coincide, and not by clock luck (ADR 0092), the test holds a
 * session of the account while the two processes sign in: both write their row and are left waiting
 * at activation. Only when the database shows both waiting, it releases it. The people, emails and
 * keys are made up.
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

// The password is saved with a small cost (see `./testing/cheap-password-hash`). The child
// processes use the app code as is: they read the cost from what is saved, so checking it also
// costs them little.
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

/** What each child process writes on finishing: the result of its sign-in and its cookies. */
interface ChildOutput {
  result: SignInResult;
  setCookie: string[];
}

/** That is how the line with which the child process says how it went starts. */
const RESULT_MARK = "mixto-test-result ";

/** The result line in what the child wrote, or throws saying what it wrote. */
function parseOutput(stdout: string, stderr: string): ChildOutput {
  const line = stdout.split("\n").find((l) => l.startsWith(RESULT_MARK));
  if (line === undefined) throw new Error(`no result from child: ${stdout} ${stderr}`);
  return JSON.parse(line.slice(RESULT_MARK.length)) as ChildOutput;
}

/** A separate Node process that builds the app authentication and signs in once. */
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

/** What the browser would send after a response of the library. */
function cookiesAfter(setCookies: string[]): Headers {
  const pairs = setCookies
    .map((line) => line.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="));
  return new Headers(pairs.length > 0 ? { cookie: pairs.join("; ") } : {});
}

/**
 * How many queries of this database wait for a lock to activate a session: the account turn (the
 * person row) or their sessions. Of two sign-ins at once, one has the turn and waits for the
 * sessions, and the other waits for the turn.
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
  // It starts two Node processes, which compile the authentication code on starting: with the
  // machine loaded that passes the 5 s of a common test. What is waited for inside is a fact (both
  // waiting in the database), not a deadline.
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
          // If the children did not arrive, what they wrote says why.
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
      // The two new ones remain; the one there was, used longest ago, was closed so as not to pass
      // two.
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
