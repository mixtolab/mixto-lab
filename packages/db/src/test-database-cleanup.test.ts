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
 * Estas pruebas dejan cosas huérfanas a propósito y comprueban que la limpieza las borra y que
 * respeta lo que está en uso. Corren contra el mismo servidor que todo el repo: otra limpieza, de
 * otro archivo de pruebas, puede borrar un huérfano antes que la de aquí. Por eso las pruebas de
 * lo huérfano solo miran que al final no quede nada, y lo que no se debe borrar se comprueba con
 * un dueño vivo de verdad.
 */
const FIXTURE = fileURLToPath(new URL("./test-database-fixture.ts", import.meta.url));
const TIMEOUT_MS = 60_000;

let admin: Client;
const children: ChildProcess[] = [];
/** Lo que cada prueba crea con nombre propio, para borrarlo al final pase lo que pase. */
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

/** Un proceso de verdad, con el `createTestDatabase` real y la misma URL de administración. */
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
 * La corrida siguiente: un proceso nuevo que solo crea su base de prueba y la borra, como hace
 * cualquier archivo de pruebas. No llama a la limpieza: la corre `createTestDatabase`.
 */
async function nextRun(): Promise<void> {
  const child = spawn(process.execPath, ["--import", "tsx", FIXTURE, "next"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  children.push(child);
  const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
  expect(code).toBe(0);
}

/** Corre la limpieza hasta que `done` se cumple: Postgres tarda un poco en soltar lo del muerto. */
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
      // La condición de terminada, de punta a punta: aquí nadie llama a
      // `cleanOrphanTestResources`. Si `createTestDatabase` dejara de correr la limpieza, lo que
      // dejó el primer proceso se quedaría para siempre y esta prueba fallaría.
      const orphan = await startFixture("orphan");
      await orphan.exited();
      // Se repite porque Postgres tarda un poco en soltar el candado del proceso que salió.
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
      // El rol era de esa base: al borrarla, drop() lo borra también.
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
    // Otra limpieza, de otro archivo, puede tener el rol en ese momento: se espera a que termine.
    await cleanUntil(async () => {
      expect(await roleExists(orphan)).toBe(false);
    });
    expect(await roleExists(other)).toBe(true);
  });

  it(
    "el servidor rechaza borrar un rol con permisos: la red de la limpieza si uno los gana a mitad",
    async () => {
      // La limpieza lee el rol y sus filas en una sola foto. Si entre esa lectura y el borrado el
      // rol gana permisos, `drop role` falla con 2BP01 y la limpieza lo deja en paz.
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
      // La limpieza corre dentro de `createTestDatabase`. Sin un tope de espera, la transacción
      // abierta de otro sobre un rol sin permisos la dejaba colgada, y con ella al archivo de
      // pruebas que la llamó, hasta que esa transacción terminara.
      const role = uniqueRole("mixto_reader_tomado_");
      extraRoles.add(role);
      const holder = new Client({ connectionString: testDatabaseAdminUrl() });
      const blocker = new Client({ connectionString: testDatabaseAdminUrl() });
      await holder.connect();
      await blocker.connect();
      let cleaning: Promise<unknown> = Promise.resolve();
      try {
        // Con el candado del rol tomado, ninguna limpieza ajena lo borra antes de que la otra
        // sesión lo tenga.
        expect(await tryLock(holder, "role", role)).toBe(true);
        await admin.query(`create role "${role}" login`);
        await blocker.query("begin");
        await blocker.query(`alter role "${role}" connection limit 5`);
        await unlock(holder, "role", role);

        const run = cleanOrphanTestResources(testDatabaseAdminUrl());
        cleaning = run.catch(() => {});
        // El plazo de aquí es solo para que la prueba falle en vez de colgarse: la limpieza
        // espera a lo más `LOCK_WAIT_MS` por el rol.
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
        // La otra sesión sigue con su transacción y el rol sigue ahí.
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
        // Sirve igual para un dueño vivo y para dos nombres que caen en la misma llave: la limpieza
        // solo sabe que no logra tomarla.
        const name = newDatabaseName();
        extraDatabases.add(name);
        const holder = new Client({ connectionString: testDatabaseAdminUrl() });
        await holder.connect();
        try {
          // El candado va antes de crear la base, como hace el dueño de verdad. Al revés, una
          // base con la marca y todavía sin candado es huérfana para la limpieza de cualquier
          // otro archivo de pruebas que parta en ese instante, y la borra.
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
        // Sin base: entre la caída y la reconexión no hay nada que una limpieza ajena pueda borrar,
        // y el nombre solo existe como candado.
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
          // La conexión nueva abre cuando el cliente nota que la anterior se cayó.
          await vi.waitFor(async () => expect(await pidOf()).not.toBe(before), {
            timeout: 10_000,
            interval: 50,
          });
          // Con los candados otra vez en la sesión nueva, nadie más puede tomar el nombre.
          expect(await tryLock(observer, "database", name)).toBe(false);
        } finally {
          await releaseName(adminUrl, name);
        }
        // Soltado el candado, otro sí puede tomarlo.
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
