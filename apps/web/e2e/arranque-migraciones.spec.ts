import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, createDatabase, runMigrations } from "@mixto/db";
import { sql } from "drizzle-orm";
import { withDatabase } from "./db";
import { ADMIN_DATABASE_URL, appEnvironment, FLOWS_BOOT, flowsDatabaseUrl } from "./env";
import { expect, test } from "./fixtures";
import { lanzarApp } from "./lanzar";
import { exigirS3 } from "./servicios";

/**
 * The serverless app compares the database with its migrations on starting (ADR 0065). The real
 * `standalone` output, the one that is deployed, is started against a database of its own that
 * sometimes is not that of its files: with a migration it does not know, with a pending one and
 * with an applied and edited one it has to die on starting, say why and not open the port; with the
 * database up to date it serves. It is skipped without the test S3 service (`TEST_S3_*`).
 */
exigirS3(test);

const JOURNAL = sql.raw('"drizzle"."__drizzle_migrations"');

interface Run {
  /** The code it ended with, or `null` if it was killed; it resolves when it ends. */
  exited: Promise<number | null>;
  output(): string;
  stop(): void;
}

function start(filesDir: string, env: Record<string, string> = {}): Run {
  let output = "";
  const app: ChildProcess = lanzarApp({
    ...process.env,
    ...appEnvironment(filesDir, FLOWS_BOOT),
    PORT: String(FLOWS_BOOT.port),
    HOSTNAME: "localhost",
    ...env,
  });
  app.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  app.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const exited = new Promise<number | null>((resolve) => app.on("exit", (code) => resolve(code)));
  return { exited, output: () => output, stop: () => app.kill("SIGTERM") };
}

async function listening(): Promise<boolean> {
  try {
    await fetch(`${FLOWS_BOOT.url}/api/health`);
    return true;
  } catch {
    return false;
  }
}

let filesDir = "";

test.beforeAll(async () => {
  filesDir = await mkdtemp(join(tmpdir(), "mixto-arranque-"));
  const admin = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    const name = sql.identifier(FLOWS_BOOT.databaseName);
    await admin.execute(sql`drop database if exists ${name} with (force)`);
    await admin.execute(sql`create database ${name}`);
  } finally {
    await closeDatabase(admin);
  }
  const fresh = createDatabase(flowsDatabaseUrl(FLOWS_BOOT), { poolMax: 2 });
  try {
    await runMigrations(fresh);
  } finally {
    await closeDatabase(fresh);
  }
});

test.afterAll(async () => {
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

/** Starts with the database as it is, waits for it to die and checks it never opened the port. */
async function mustNotStart(): Promise<string> {
  const run = start(filesDir);
  const code = await run.exited;
  expect(code).toBe(1);
  expect(await listening()).toBe(false);
  const output = run.output();
  // Neither the database address nor its password.
  expect(output).not.toContain(flowsDatabaseUrl(FLOWS_BOOT));
  // A database without a password has none to leak, and every text contains the empty one.
  const { password } = new URL(ADMIN_DATABASE_URL);
  if (password !== "") expect(output).not.toContain(password);
  return output;
}

test.describe("la app serverless al arrancar compara la base con sus migraciones", () => {
  test("con una migración que sus archivos no tienen, no arranca y lo dice", async () => {
    await withDatabase(
      (db) =>
        db.execute(
          sql`insert into ${JOURNAL} (hash, created_at) values ('de-una-version-mas-nueva', 9999999999999)`,
        ),
      FLOWS_BOOT,
    );
    try {
      const output = await mustNotStart();
      expect(output).toContain("do not match the migration files");
      expect(output).toContain("this version has no file for");
    } finally {
      await withDatabase(
        (db) => db.execute(sql`delete from ${JOURNAL} where created_at = 9999999999999`),
        FLOWS_BOOT,
      );
    }
  });

  test("con una migración pendiente, no arranca y dice que hay que migrar", async () => {
    const removed = await withDatabase(async (db) => {
      const last = await db.execute<{ id: number; hash: string; created_at: string }>(
        sql`delete from ${JOURNAL} where id = (select max(id) from ${JOURNAL}) returning id, hash, created_at::text as created_at`,
      );
      return last.rows[0];
    }, FLOWS_BOOT);
    expect(removed).toBeDefined();
    try {
      const output = await mustNotStart();
      expect(output).toContain("is not applied in the database yet");
      expect(output).toContain("Run the migration with the direct database address");
    } finally {
      await withDatabase(
        (db) =>
          db.execute(
            sql`insert into ${JOURNAL} (hash, created_at) values (${removed?.hash}, ${removed?.created_at}::bigint)`,
          ),
        FLOWS_BOOT,
      );
    }
  });

  test("con una migración aplicada y editada, no arranca y dice cuál", async () => {
    const original = await withDatabase(async (db) => {
      const first = await db.execute<{ id: number; hash: string }>(
        sql`select id, hash from ${JOURNAL} order by id limit 1`,
      );
      const row = first.rows[0];
      expect(row).toBeDefined();
      await db.execute(sql`update ${JOURNAL} set hash = 'otro-sql' where id = ${row?.id}`);
      return row;
    }, FLOWS_BOOT);
    try {
      const output = await mustNotStart();
      expect(output).toContain("was applied with other SQL than the file of this version has");
      expect(output).toContain("0000_init");
    } finally {
      await withDatabase(
        (db) =>
          db.execute(
            sql`update ${JOURNAL} set hash = ${original?.hash} where id = ${original?.id}`,
          ),
        FLOWS_BOOT,
      );
    }
  });

  test("mientras compara no atiende ninguna petición, y al fallar tampoco después", async () => {
    // A newer database, with the journal locked by another connection: the comparison is left
    // waiting and the port may be open. A request that arrives at that moment cannot receive a
    // response from the app.
    await withDatabase(
      (db) =>
        db.execute(
          sql`insert into ${JOURNAL} (hash, created_at) values ('de-una-version-mas-nueva', 9999999999999)`,
        ),
      FLOWS_BOOT,
    );
    const holder = createDatabase(flowsDatabaseUrl(FLOWS_BOOT), { poolMax: 2 });
    const connection = await holder.$client.connect();
    let run: Run | undefined;
    try {
      await connection.query("begin");
      await connection.query(
        `lock table ${"drizzle.__drizzle_migrations"} in access exclusive mode`,
      );
      run = start(filesDir);
      // The comparison is already waiting in the database.
      for (;;) {
        // Through another connection: inside a transaction, `pg_stat_activity` stays with what it
        // saw.
        const waiting = await holder.$client.query(
          "select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like '%__drizzle_migrations%order by created_at%'",
        );
        if (waiting.rowCount !== 0) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      // The port opens before `register` finishes: the request is sent when it allows it.
      let settled = false;
      const request = fetch(`${FLOWS_BOOT.url}/login`).then(
        (response) => {
          settled = true;
          return response.status;
        },
        () => {
          settled = true;
          return 0;
        },
      );
      // Only looks one way: if the app responded something while it compares, it fails here.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(settled, "la app respondió mientras comparaba").toBe(false);
      await connection.query("rollback");
      expect(await run.exited).toBe(1);
      expect(await request).toBe(0);
      expect(await listening()).toBe(false);
    } finally {
      await connection.query("rollback").catch(() => {});
      connection.release();
      await closeDatabase(holder);
      run?.stop();
      await withDatabase(
        (db) => db.execute(sql`delete from ${JOURNAL} where created_at = 9999999999999`),
        FLOWS_BOOT,
      );
    }
  });

  test("con una base que acepta la conexión y no contesta, no se queda colgada", async () => {
    // A server that receives the connection and stays silent, on a port the system gives: what the
    // app sees with a stuck connection broker. Without a deadline it stayed alive forever, with the
    // port open, without serving and without writing anything.
    const sockets: Socket[] = [];
    const mute = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => mute.listen(0, "127.0.0.1", resolve));
    const address = mute.address();
    if (address === null || typeof address === "string") throw new Error("unreachable");
    const run = start(filesDir, {
      DATABASE_URL: `postgres://usuario_mudo:clave-muda-5512@127.0.0.1:${address.port}/base_muda`,
    });
    try {
      // Without a deadline of its own: if the app hangs, the walkthrough's cuts it.
      expect(await run.exited).toBe(1);
      expect(sockets.length).toBeGreaterThan(0);
      expect(await listening()).toBe(false);
      const output = run.output();
      expect(output).toContain("Could not read the migration journal from the database (TIMEOUT)");
      for (const secret of ["127.0.0.1", String(address.port), "usuario_mudo", "clave-muda-5512"]) {
        expect(output).not.toContain(secret);
      }
    } finally {
      run.stop();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => mute.close(() => resolve()));
    }
  });

  test("con la base al día arranca y atiende", async () => {
    const run = start(filesDir);
    try {
      // Waits for it to serve or to die, without a deadline of its own: the walkthrough's cuts if
      // it does not happen.
      let status = 0;
      let alive = true;
      void run.exited.then(() => {
        alive = false;
      });
      while (status === 0 && alive) {
        try {
          status = (await fetch(`${FLOWS_BOOT.url}/login`)).status;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
      expect(alive, run.output()).toBe(true);
      expect(status).toBe(200);
    } finally {
      run.stop();
      await run.exited;
    }
  });
});
