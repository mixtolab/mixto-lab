import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, testDatabaseAdminUrl } from "./test-database";
import {
  cleanOrphanTestResources,
  dropRoleIfExists,
  LOCK_WAIT_MS,
  newDatabaseName,
  testLockKey,
  tryLock,
  unlock,
} from "./test-database-cleanup";
import { claimTestDatabaseName, ownerClient, releaseName } from "./test-database-owner";

/**
 * These tests leave orphan things on purpose and check that the cleanup deletes them and that it
 * respects what is in use. They run against the same server as the whole repo: another cleanup, of
 * another test file, may delete an orphan before the one here. That is why the orphan tests only
 * look that in the end nothing is left, and what must not be deleted is checked with a really live
 * owner.
 */
const FIXTURE = fileURLToPath(new URL("./test-database-fixture.ts", import.meta.url));
const TIMEOUT_MS = 60_000;

let admin: Client;
const children: ChildProcess[] = [];
/** What each test creates with its own name, to delete it at the end come what may. */
const extraDatabases = new Set<string>();
const extraRoles = new Set<string>();

beforeAll(async () => {
  admin = new Client({ connectionString: testDatabaseAdminUrl() });
  await admin.connect();
});

afterAll(async () => {
  for (const child of children) child.kill("SIGKILL");
  for (const name of extraDatabases) {
    await admin.query(`drop database if exists "${name}" with (force)`).catch(() => {});
  }
  for (const role of extraRoles) await dropRoleIfExists(admin, role).catch(() => {});
  await admin.end();
});

const databaseExists = async (name: string) =>
  (await admin.query("select 1 from pg_database where datname = $1", [name])).rowCount !== 0;
const roleExists = async (name: string) =>
  (await admin.query("select 1 from pg_roles where rolname = $1", [name])).rowCount !== 0;
const uniqueRole = (prefix: string) => `${prefix}${randomBytes(6).toString("hex")}`;

interface Fixture {
  readonly child: ChildProcess;
  readonly database: string;
  readonly role: string;
  exited(): Promise<void>;
}

/** A real process, with the real `createTestDatabase` and the same administration URL. */
async function startFixture(mode: "orphan" | "alive"): Promise<Fixture> {
  const role = uniqueRole("mixto_reader_fixture_");
  extraRoles.add(role);
  const child = spawn(process.execPath, ["--import", "tsx", FIXTURE, mode, role], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let output = "";
  const names = await new Promise<{ database: string; role: string }>((resolve, reject) => {
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const line = output.split("\n")[0];
      if (output.includes("\n") && line) resolve(JSON.parse(line));
    });
    child.once("exit", (code) => reject(new Error(`el hijo salió con ${code} sin dar nombres`)));
  }).catch(async (error: unknown) => {
    await exited;
    throw error;
  });
  extraDatabases.add(names.database);
  return { child, ...names, exited: () => exited };
}

/**
 * The next run: a new process that only creates its test database and deletes it, as any test file
 * does. It does not call the cleanup: `createTestDatabase` runs it.
 */
async function nextRun(): Promise<void> {
  const child = spawn(process.execPath, ["--import", "tsx", FIXTURE, "next"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  children.push(child);
  const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
  expect(code).toBe(0);
}

/**
 * Runs the cleanup until `done` holds: Postgres takes a bit to release what belonged to the dead
 * one.
 */
async function cleanUntil(done: () => Promise<void>): Promise<void> {
  await vi.waitFor(
    async () => {
      await cleanOrphanTestResources(testDatabaseAdminUrl());
      await done();
    },
    { timeout: 20_000, interval: 100 },
  );
}

describe("limpieza de bases y roles huérfanos", () => {
  it(
    "borra la base y el rol que dejó un proceso que salió sin borrarlos",
    async () => {
      const orphan = await startFixture("orphan");
      await orphan.exited();
      await cleanUntil(async () => {
        expect(await databaseExists(orphan.database)).toBe(false);
        expect(await roleExists(orphan.role)).toBe(false);
      });
    },
    TIMEOUT_MS,
  );

  it(
    "la corrida siguiente borra lo que dejó la anterior, sin que nadie más llame a la limpieza",
    async () => {
      // The finished condition, end to end: here nobody calls `cleanOrphanTestResources`. If
      // `createTestDatabase` stopped running the cleanup, what the first process left would stay
      // forever and this test would fail.
      const orphan = await startFixture("orphan");
      await orphan.exited();
      // It is repeated because Postgres takes a bit to release the lock of the process that left.
      await vi.waitFor(
        async () => {
          await nextRun();
          expect(await databaseExists(orphan.database)).toBe(false);
          expect(await roleExists(orphan.role)).toBe(false);
        },
        { timeout: 30_000, interval: 100 },
      );
    },
    TIMEOUT_MS,
  );

  it(
    "no toca la base de un dueño vivo ni su rol, y los borra cuando el dueño muere",
    async () => {
      const alive = await startFixture("alive");
      const report = await cleanOrphanTestResources(testDatabaseAdminUrl());
      expect(await databaseExists(alive.database)).toBe(true);
      expect(await roleExists(alive.role)).toBe(true);
      expect(report.skipped).toContain(alive.database);
      expect(report.databases).not.toContain(alive.database);
      expect(report.roles).not.toContain(alive.role);

      alive.child.kill("SIGKILL");
      await alive.exited();
      await cleanUntil(async () => {
        expect(await databaseExists(alive.database)).toBe(false);
        expect(await roleExists(alive.role)).toBe(false);
      });
    },
    TIMEOUT_MS,
  );

  it(
    "no toca la base de este mismo proceso, aunque la limpieza corra con otra conexión",
    async () => {
      const test = await createTestDatabase({ migrate: false });
      const name = new URL(test.url).pathname.slice(1);
      try {
        const report = await cleanOrphanTestResources(testDatabaseAdminUrl());
        expect(await databaseExists(name)).toBe(true);
        expect(report.skipped).toContain(name);
      } finally {
        await test.drop();
      }
      expect(await databaseExists(name)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "no toca un rol de lectura con permisos en una base viva, y drop() lo borra con la base",
    async () => {
      const test = await createTestDatabase({ migrate: false });
      const role = uniqueRole("mixto_reader_live_");
      extraRoles.add(role);
      try {
        await test.db.$client.query(
          `create role "${role}" login; create schema live_data; grant usage on schema live_data to "${role}"`,
        );
        const report = await cleanOrphanTestResources(testDatabaseAdminUrl());
        expect(await roleExists(role)).toBe(true);
        expect(report.roles).not.toContain(role);
      } finally {
        await test.drop();
      }
      // The role belonged to that database: on deleting it, drop() deletes it too.
      expect(await roleExists(role)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "no toca un rol de lectura que tiene permiso de conexión a una base viva",
    async () => {
      const test = await createTestDatabase({ migrate: false });
      const name = new URL(test.url).pathname.slice(1);
      const role = uniqueRole("mixto_reader_connect_");
      extraRoles.add(role);
      try {
        await test.db.$client.query(
          `create role "${role}" login; grant connect on database "${name}" to "${role}"`,
        );
        await cleanOrphanTestResources(testDatabaseAdminUrl());
        expect(await roleExists(role)).toBe(true);
      } finally {
        await test.drop();
      }
      expect(await roleExists(role)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it("borra un rol de lectura sin nada suyo, y deja en paz a los roles de otro prefijo", async () => {
    const orphan = uniqueRole("mixto_reader_orphan_");
    const other = uniqueRole("mixto_other_");
    extraRoles.add(orphan);
    extraRoles.add(other);
    await admin.query(`create role "${orphan}" login`);
    await admin.query(`create role "${other}" login`);
    // Another cleanup, of another file, may have the role at that moment: it is waited for to
    // finish.
    await cleanUntil(async () => {
      expect(await roleExists(orphan)).toBe(false);
    });
    expect(await roleExists(other)).toBe(true);
  });

  it(
    "el servidor rechaza borrar un rol con permisos: la red de la limpieza si uno los gana a mitad",
    async () => {
      // The cleanup reads the role and its rows in a single snapshot. If between that read and the
      // deletion the role gains permissions, `drop role` fails with 2BP01 and the cleanup leaves it
      // alone.
      const role = uniqueRole("mixto_reader_late_");
      extraRoles.add(role);
      const test = await createTestDatabase({ migrate: false });
      try {
        await test.db.$client.query(
          `create role "${role}" login; create schema late_data; grant usage on schema late_data to "${role}"`,
        );
        await expect(admin.query(`drop role "${role}"`)).rejects.toMatchObject({ code: "2BP01" });
      } finally {
        await test.drop();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "no se queda esperando por un rol que otra sesión tiene tomado: lo salta y termina",
    async () => {
      // The cleanup runs inside `createTestDatabase`. Without a waiting cap, another's open
      // transaction on a role without permissions left it hung, and with it the test file that
      // called it, until that transaction ended.
      const role = uniqueRole("mixto_reader_tomado_");
      extraRoles.add(role);
      const holder = new Client({ connectionString: testDatabaseAdminUrl() });
      const blocker = new Client({ connectionString: testDatabaseAdminUrl() });
      await holder.connect();
      await blocker.connect();
      let cleaning: Promise<unknown> = Promise.resolve();
      try {
        // With the role lock taken, no foreign cleanup deletes it before the other session has it.
        expect(await tryLock(holder, "role", role)).toBe(true);
        await admin.query(`create role "${role}" login`);
        await blocker.query("begin");
        await blocker.query(`alter role "${role}" connection limit 5`);
        await unlock(holder, "role", role);

        const run = cleanOrphanTestResources(testDatabaseAdminUrl());
        cleaning = run.catch(() => {});
        // The deadline here is only for the test to fail instead of hanging: the cleanup waits at
        // most `LOCK_WAIT_MS` for the role.
        const outcome = await Promise.race([
          run.then(() => "terminó"),
          new Promise<string>((resolve) =>
            setTimeout(() => resolve("sigue esperando"), LOCK_WAIT_MS * 15),
          ),
        ]);
        expect(outcome).toBe("terminó");
        const report = await run;
        expect(report.roles).not.toContain(role);
        expect(report.skipped).toContain(role);
        expect(report.failures.filter((failure) => failure.includes(role))).toEqual([]);
        // The other session goes on with its transaction and the role is still there.
        expect(await roleExists(role)).toBe(true);
      } finally {
        await blocker.query("rollback").catch(() => {});
        await blocker.end();
        await cleaning;
        await holder.end();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "dos borrados del mismo rol a la vez no fallan si el rol ya no existe",
    async () => {
      const second = new Client({ connectionString: testDatabaseAdminUrl() });
      await second.connect();
      try {
        for (let round = 0; round < 40; round += 1) {
          const role = uniqueRole("mixto_reader_race_");
          extraRoles.add(role);
          await admin.query(`create role "${role}" login`);
          const results = await Promise.allSettled([
            dropRoleIfExists(admin, role),
            dropRoleIfExists(second, role),
          ]);
          expect(results.map((each) => each.status)).toEqual(["fulfilled", "fulfilled"]);
          expect(await roleExists(role)).toBe(false);
        }
      } finally {
        await second.end();
      }
    },
    TIMEOUT_MS,
  );

  describe("bases sin la marca del candado", () => {
    it(
      "una de nombre viejo se deja como está, sin importar su edad, y la limpieza no falla por ella",
      async () => {
        const old = `mixto_test_${Date.now() - 400 * 24 * 60 * 60 * 1000}_${Math.floor(Math.random() * 1e6)}`;
        extraDatabases.add(old);
        await admin.query(`create database "${old}"`);
        const report = await cleanOrphanTestResources(testDatabaseAdminUrl());
        expect(await databaseExists(old)).toBe(true);
        expect(report.databases).not.toContain(old);
        expect(report.failures.filter((failure) => failure.includes(old))).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      "las bases de otro nombre no se tocan nunca",
      async () => {
        const other = `mixto_test_notas_${randomBytes(4).toString("hex")}`;
        extraDatabases.add(other);
        await admin.query(`create database "${other}"`);
        await cleanOrphanTestResources(testDatabaseAdminUrl());
        expect(await databaseExists(other)).toBe(true);
      },
      TIMEOUT_MS,
    );
  });

  describe("el candado de la base", () => {
    it(
      "si otra sesión tiene la llave del nombre, la limpieza se salta la base y la borra al soltarse",
      async () => {
        // It serves the same for a live owner and for two names that fall on the same key: the
        // cleanup only knows that it cannot take it.
        const name = newDatabaseName();
        extraDatabases.add(name);
        const holder = new Client({ connectionString: testDatabaseAdminUrl() });
        await holder.connect();
        try {
          // The lock goes before creating the database, as the real owner does. The other way
          // round, a database with the mark and still without a lock is an orphan for the cleanup
          // of any other test file that starts at that instant, and it deletes it.
          expect(await tryLock(holder, "database", name)).toBe(true);
          await admin.query(`create database "${name}"`);
          const report = await cleanOrphanTestResources(testDatabaseAdminUrl());
          expect(await databaseExists(name)).toBe(true);
          expect(report.skipped).toContain(name);
          await unlock(holder, "database", name);
        } finally {
          await holder.end();
        }
        await cleanUntil(async () => {
          expect(await databaseExists(name)).toBe(false);
        });
      },
      TIMEOUT_MS,
    );

    it("la llave depende del nombre y no choca con la del candado de las migraciones", () => {
      expect(testLockKey("database", "mixto_test_owned_1_aa")).toEqual(
        testLockKey("database", "mixto_test_owned_1_aa"),
      );
      expect(testLockKey("database", "mixto_test_owned_1_aa")).not.toEqual(
        testLockKey("database", "mixto_test_owned_1_ab"),
      );
      expect(testLockKey("database", "x")).not.toEqual(testLockKey("role", "x"));
    });

    it(
      "quien crea una base elige otro nombre si la llave del primero ya la tiene otro",
      async () => {
        const taken = newDatabaseName();
        const fresh = newDatabaseName();
        const holder = new Client({ connectionString: testDatabaseAdminUrl() });
        await holder.connect();
        try {
          expect(await tryLock(holder, "database", taken)).toBe(true);
          const names = [taken, fresh];
          const claimed = await claimTestDatabaseName(
            testDatabaseAdminUrl(),
            () => names.shift() ?? fresh,
          );
          expect(claimed).toBe(fresh);
          await releaseName(testDatabaseAdminUrl(), claimed);
        } finally {
          await holder.end();
        }
      },
      TIMEOUT_MS,
    );

    it(
      "si no consigue ninguna llave libre, falla en vez de esperar",
      async () => {
        const taken = newDatabaseName();
        const holder = new Client({ connectionString: testDatabaseAdminUrl() });
        await holder.connect();
        try {
          expect(await tryLock(holder, "database", taken)).toBe(true);
          await expect(claimTestDatabaseName(testDatabaseAdminUrl(), () => taken)).rejects.toThrow(
            /Could not take the lock/,
          );
        } finally {
          await holder.end();
        }
      },
      TIMEOUT_MS,
    );

    it(
      "si la conexión del dueño se cae, la nueva vuelve a tomar sus candados",
      async () => {
        // Without a database: between the drop and the reconnection there is nothing a foreign
        // cleanup can delete, and the name only exists as a lock.
        const adminUrl = testDatabaseAdminUrl();
        const name = await claimTestDatabaseName(adminUrl);
        const observer = new Client({ connectionString: adminUrl });
        await observer.connect();
        try {
          const pidOf = async () =>
            Number(
              (await (await ownerClient(adminUrl)).query("select pg_backend_pid() as pid")).rows[0]
                ?.pid,
            );
          const before = await pidOf();
          expect(await tryLock(observer, "database", name)).toBe(false);
          await admin.query("select pg_terminate_backend($1)", [before]);
          // The new connection opens when the client notices the previous one dropped.
          await vi.waitFor(async () => expect(await pidOf()).not.toBe(before), {
            timeout: 10_000,
            interval: 50,
          });
          // With the locks again in the new session, nobody else can take the name.
          expect(await tryLock(observer, "database", name)).toBe(false);
        } finally {
          await releaseName(adminUrl, name);
        }
        // The lock released, another can take it.
        try {
          expect(await tryLock(observer, "database", name)).toBe(true);
        } finally {
          await observer.end();
        }
      },
      TIMEOUT_MS,
    );
  });

  it(
    "cierra la conexión del dueño cuando suelta su última base",
    async () => {
      const test = await createTestDatabase({ migrate: false });
      const owner = await ownerClient(testDatabaseAdminUrl());
      const pid = Number((await owner.query("select pg_backend_pid() as pid")).rows[0]?.pid);
      await test.drop();
      await vi.waitFor(
        async () => {
          const alive = await admin.query("select 1 from pg_stat_activity where pid = $1", [pid]);
          expect(alive.rowCount).toBe(0);
        },
        { timeout: 5000, interval: 50 },
      );
    },
    TIMEOUT_MS,
  );
});
