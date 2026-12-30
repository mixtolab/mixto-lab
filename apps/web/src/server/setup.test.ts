/**
 * Condition of task 6: with an empty database, the first start creates owner and workspace; with an
 * existing user, it stays closed (the page responds 404).
 */
import { factoryTheme, isAppError, OWNER_ROLE } from "@mixto/core";
import {
  closeDatabase,
  createDatabase,
  type Database,
  type DatabaseExecutor,
  findActor,
  member,
  theme,
  user,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkspaceSettings } from "@/lib/workspace-settings";
import { createFirstOwner, type FirstOwnerInput, hasAnyUser } from "./setup";
import { insertUser } from "./test-helpers";
import { workspaceTheme } from "./theme";

let t: TestDatabase;

const settings = (slug: string): WorkspaceSettings => ({
  name: "Huerto de Prueba",
  slug,
  timezone: "Etc/UTC",
  locale: "es",
  formatLocale: "es",
  currency: "XTS",
  weekStart: 1,
});

beforeEach(async () => {
  t = await createTestDatabase();
});

afterEach(async () => {
  await t?.drop();
});

describe("primer arranque", () => {
  it("con base vacía crea propietario, espacio, membresía y tema", async () => {
    expect(await hasAnyUser(t.db)).toBe(false);
    const result = await createFirstOwner(t.db, {
      workspace: settings("huerto"),
      createOwner: (tx) => insertUser(tx, "ana@ejemplo.test"),
    });
    expect(result.workspaceSlug).toBe("huerto");
    expect(await hasAnyUser(t.db)).toBe(true);

    const [ws] = await t.db.select().from(workspace).where(eq(workspace.id, result.workspaceId));
    expect(ws).toMatchObject({ name: "Huerto de Prueba", timezone: "Etc/UTC", currency: "XTS" });
    const actor = await findActor(t.db, {
      userId: result.userId,
      workspaceId: result.workspaceId,
    });
    expect(actor?.role).toBe(OWNER_ROLE);
    expect(await workspaceTheme(t.db, result.workspaceId)).toEqual(factoryTheme);
    expect(await t.db.select().from(theme)).toHaveLength(1);
  });

  it("con un usuario existente queda cerrado y no crea nada", async () => {
    await insertUser(t.db, "alguien@ejemplo.test");
    const attempt = createFirstOwner(t.db, {
      workspace: settings("otro"),
      createOwner: (tx) => insertUser(tx, "intruso@ejemplo.test"),
    });
    await expect(attempt).rejects.toSatisfy(
      (e) => isAppError(e) && e.code === "not_found" && e.details.reason === "setupClosed",
    );
    expect(await t.db.select().from(workspace)).toHaveLength(0);
    expect(await t.db.select().from(user)).toHaveLength(1);
  });

  it("dos primeros arranques a la vez dejan un solo propietario", async () => {
    const results = await Promise.allSettled([
      createFirstOwner(t.db, {
        workspace: settings("uno"),
        createOwner: (tx) => insertUser(tx, "uno@ejemplo.test"),
      }),
      createFirstOwner(t.db, {
        workspace: settings("dos"),
        createOwner: (tx) => insertUser(tx, "dos@ejemplo.test"),
      }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await t.db.select().from(user)).toHaveLength(1);
    expect(await t.db.select().from(workspace)).toHaveLength(1);
    expect(await t.db.select().from(member)).toHaveLength(1);
  });

  it("si falla una parte, no queda nada a medias", async () => {
    const attempt = createFirstOwner(t.db, {
      workspace: { ...settings("huerto"), currency: "xx" },
      createOwner: (tx) => insertUser(tx, "ana@ejemplo.test"),
    });
    await expect(attempt).rejects.toThrow();
    expect(await hasAnyUser(t.db)).toBe(false);
  });
});

/** The fixed number the lock used before ADR 0067. */
const OLD_SETUP_LOCK = 7_216_530_915;

const isSetupClosed = (e: unknown): boolean =>
  isAppError(e) && e.code === "not_found" && e.details.reason === "setupClosed";

type LockRow = {
  locktype: string;
  mode: string;
  /** Table name, if the lock is on a table. */
  relation: string | null;
};

/** What this connection has taken now, except what is not a data lock. */
async function locksOfThisSession(db: DatabaseExecutor): Promise<LockRow[]> {
  const result = await db.execute<LockRow>(sql`
    select l.locktype, l.mode, c.relname as relation
    from pg_locks l left join pg_class c on c.oid = l.relation
    where l.pid = pg_backend_pid() and l.locktype not in ('virtualxid', 'transactionid')
      and c.relname is distinct from 'pg_locks'`);
  return result.rows;
}

/**
 * Another session of the same database: its own pool of a single connection, so everything it takes
 * at session level stays in a connection the test knows.
 */
function otherSession(): Database {
  return createDatabase(t.url, { poolMax: 1 });
}

/** The Postgres code of an error, even if drizzle wraps it in `cause`. */
function sqlState(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth += 1) {
    if ("code" in current && typeof current.code === "string") return current.code;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

/** Waits for at least `n` sessions to be waiting for the first start's turn. */
async function waitForWaitersOnTurn(n: number, stop: AbortSignal): Promise<void> {
  while (!stop.aborted) {
    const result = await t.db.execute<{ waiting: number }>(sql`
      select count(*)::int as waiting
      from pg_locks l
      where not l.granted and l.locktype = 'relation' and l.relation = 'mixto_turns.first_owner_turn'::regclass`);
    if ((result.rows[0]?.waiting ?? 0) >= n) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The messages of an error and of its causes: drizzle leaves Postgres's in `cause`. */
function messageChain(error: unknown): string {
  const messages: string[] = [];
  let current = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    messages.push(current.message);
    current = current.cause;
  }
  return messages.length > 0 ? messages.join(" <- ") : String(error);
}

/**
 * Waits for a fact that can only happen while all the submissions in `sends` are still in progress.
 * If one ends earlier, the fact is no longer going to arrive as the test assumes: it fails right
 * there and says which ended and with what cause, instead of waiting on until the test deadline,
 * which would only say "timed out". The wait is cut by the fact, the end of a submission or, if
 * neither happens, the test deadline. `stop` tells a loop to stop looking.
 */
async function whileAllRunning(
  sends: Readonly<Record<string, Promise<unknown>>>,
  fact: (stop: AbortSignal) => Promise<void>,
): Promise<void> {
  const done = new AbortController();
  const endedEarly = Object.entries(sends).map(([name, send]) =>
    send.then(
      () => {
        throw new Error(`${name} terminó sin error antes de lo que la prueba esperaba`);
      },
      (cause: unknown) => {
        throw new Error(
          `${name} falló antes de lo que la prueba esperaba: ${messageChain(cause)}`,
          {
            cause,
          },
        );
      },
    ),
  );
  try {
    await Promise.race([fact(done.signal), ...endedEarly]);
  } finally {
    done.abort();
  }
}

/**
 * Two first starts that cross: the second arrives when the first has already created its user and
 * holds the turn uncommitted, and the first does not go on until the second is waiting for that
 * turn. Returns how each ended. The two options are for the tests that provoke the failure of a
 * submission.
 */
async function sendTwoAtOnce(
  options: { createFirst?: FirstOwnerInput["createOwner"]; secondDb?: DatabaseExecutor } = {},
) {
  const createFirst = options.createFirst ?? ((tx) => insertUser(tx, "uno@ejemplo.test"));
  let openGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  let firstInside: () => void = () => {};
  const inside = new Promise<void>((resolve) => {
    firstInside = resolve;
  });
  // The first has already created its user and waits, with the turn taken and uncommitted.
  const first = createFirstOwner(t.db, {
    workspace: settings("uno"),
    createOwner: async (tx) => {
      const created = await createFirst(tx);
      firstInside();
      await gate;
      return created;
    },
  });
  const sends: Promise<unknown>[] = [first];
  try {
    await whileAllRunning({ "el primer envío": first }, () => inside);
    // The second looks (the database still has no committed users), enters its transaction and is
    // left waiting for the turn: `pg_locks` checks it, not a deadline.
    const second = createFirstOwner(options.secondDb ?? t.db, {
      workspace: settings("dos"),
      createOwner: (tx) => insertUser(tx, "dos@ejemplo.test"),
    });
    sends.push(second);
    await whileAllRunning({ "el primer envío": first, "el segundo envío": second }, (stop) =>
      waitForWaitersOnTurn(1, stop),
    );
    openGate();
    return await Promise.allSettled([first, second]);
  } finally {
    // Also if something failed: the first releases its transaction, and the database can be
    // dropped.
    openGate();
    await Promise.allSettled(sends);
  }
}

describe("el turno del primer arranque (ADR 0067)", () => {
  it("con otra sesión que tiene el número fijo de antes, el formulario no espera", async () => {
    const other = otherSession();
    let release: () => void = () => {};
    const mayEnd = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken: () => void = () => {};
    const takenOnce = new Promise<void>((resolve) => {
      taken = resolve;
    });
    // The two forms of the old lock, from the same session: the session one and the transaction
    // one, the latter with the transaction open until the test ends.
    const holder = other.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_lock(${OLD_SETUP_LOCK})`);
      await tx.execute(sql`select pg_advisory_xact_lock(${OLD_SETUP_LOCK})`);
      taken();
      await mayEnd;
    });
    try {
      await takenOnce;
      const advisory = await t.db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and granted`,
      );
      expect(advisory.rows[0]?.n).toBeGreaterThanOrEqual(1);

      const result = await createFirstOwner(t.db, {
        workspace: settings("huerto"),
        createOwner: (tx) => insertUser(tx, "ana@ejemplo.test"),
      });
      expect(result.workspaceSlug).toBe("huerto");
      expect(await t.db.select().from(user)).toHaveLength(1);

      // With the start already closed, the same number taken does not make one wait either.
      await expect(
        createFirstOwner(t.db, {
          workspace: settings("otro"),
          createOwner: (tx) => insertUser(tx, "intruso@ejemplo.test"),
        }),
      ).rejects.toSatisfy(isSetupClosed);
    } finally {
      release();
      await holder.catch(() => {});
      await closeDatabase(other);
    }
  });

  it("dos envíos a la vez, cada uno con su conexión, crean un solo primer usuario", async () => {
    const [a, b] = await sendTwoAtOnce();
    expect(a.status).toBe("fulfilled");
    expect(b.status).toBe("rejected");
    if (b.status === "rejected") expect(isSetupClosed(b.reason)).toBe(true);
    expect(await t.db.select().from(user)).toHaveLength(1);
    expect(await t.db.select().from(workspace)).toHaveLength(1);
    expect(await t.db.select().from(member)).toHaveLength(1);
  });

  it("si el primer envío de los dos falla, la prueba dice su causa y no espera al plazo", async () => {
    const run = sendTwoAtOnce({
      createFirst: () => Promise.reject(new Error("causa inventada del primero")),
    });
    await expect(run).rejects.toThrow(/^el primer envío falló .*causa inventada del primero/s);
    expect(await hasAnyUser(t.db)).toBe(false);
  });

  it("si el segundo envío de los dos falla, la prueba dice su causa y no espera al plazo", async () => {
    // A connection that already closed: the second fails on its first read, without reaching the
    // turn.
    const closed = otherSession();
    await closeDatabase(closed);
    await expect(sendTwoAtOnce({ secondDb: closed })).rejects.toThrow(
      /^el segundo envío falló .*Cannot use a pool after calling end on the pool/s,
    );
    // The first is not left halfway: its way is opened and it commits before the test ends.
    expect(await t.db.select().from(user)).toHaveLength(1);
  });

  it("con el arranque cerrado no toma ningún candado", async () => {
    await insertUser(t.db, "alguien@ejemplo.test");
    // Inside an open transaction, `pg_locks` shows everything the submission took. It is given that
    // transaction as if it were the database and, for each transaction the submission opens, it is
    // looked at what it had taken just before ending (an error undoes it and releases what it took,
    // so looking afterwards would see nothing).
    const opened: LockRow[][] = [];
    await t.db.transaction(async (outer) => {
      const spy = new Proxy(outer, {
        get(target, prop) {
          if (prop !== "transaction") {
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return (run: Parameters<typeof outer.transaction>[0]) =>
            target.transaction(async (inner) => {
              try {
                return await run(inner);
              } finally {
                opened.push(await locksOfThisSession(inner));
              }
            });
        },
      });
      await expect(
        createFirstOwner(spy, {
          workspace: settings("otro"),
          createOwner: (inner) => insertUser(inner, "intruso@ejemplo.test"),
        }),
      ).rejects.toSatisfy(isSetupClosed);
      // It does not even open a transaction of its own, and of what it looks at only the read is
      // left.
      expect(opened).toEqual([]);
      const taken = await locksOfThisSession(outer);
      expect(taken.filter((r) => r.mode !== "AccessShareLock")).toEqual([]);
    });
  });

  it("con el arranque abierto, el turno es de la tabla de los turnos y no un número", async () => {
    const opened: LockRow[][] = [];
    await t.db.transaction(async (outer) => {
      const spy = new Proxy(outer, {
        get(target, prop) {
          if (prop !== "transaction") {
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return (run: Parameters<typeof outer.transaction>[0]) =>
            target.transaction(async (inner) => {
              const result = await run(inner);
              opened.push(await locksOfThisSession(inner));
              return result;
            });
        },
      });
      await createFirstOwner(spy, {
        workspace: settings("huerto"),
        createOwner: (inner) => insertUser(inner, "ana@ejemplo.test"),
      });
    });
    expect(opened).toHaveLength(1);
    const [taken] = opened;
    expect(taken?.some((r) => r.locktype === "advisory")).toBe(false);
    expect(
      taken?.some((r) => r.relation === "first_owner_turn" && r.mode === "ExclusiveLock"),
    ).toBe(true);
  });

  it("supuesto: con una versión anterior a la vez, quedan dos propietarios y no se pierde nada", async () => {
    // The old turn (fixed number) and the current one (table) do not exclude each other, and the
    // number is not taken again (ADR 0054, ADR 0067). Updating demands stopping first every
    // instance with the previous code (ADR 0064): this test measures what happens if that fails,
    // right at the first start. Both submissions pass; they are two accounts with two workspaces,
    // without losing or mixing anything.
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let insideOld: () => void = () => {};
    const inside = new Promise<void>((resolve) => {
      insideOld = resolve;
    });
    const previousVersion = t.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${OLD_SETUP_LOCK})`);
      expect(await hasAnyUser(tx)).toBe(false);
      const created = await insertUser(tx, "vieja@ejemplo.test");
      insideOld();
      await gate;
      return created;
    });
    await inside;
    const current = await createFirstOwner(t.db, {
      workspace: settings("nueva"),
      createOwner: (tx) => insertUser(tx, "nueva@ejemplo.test"),
    });
    openGate();
    const old = await previousVersion;
    const emails = (await t.db.select({ email: user.email }).from(user)).map((u) => u.email);
    expect(emails.sort()).toEqual(["nueva@ejemplo.test", "vieja@ejemplo.test"]);
    expect(current.userId).not.toBe(old.id);
    expect(await t.db.select().from(workspace)).toHaveLength(1);
  });

  it("un rol sin permisos no nombra el turno ni deja nada tomado sobre él", async () => {
    const role = `mixto_sin_permisos_${Date.now().toString(36)}`;
    await t.db.execute(sql.raw(`create role ${role} nologin`));
    const other = otherSession();
    const turnOid = (
      await t.db.execute<{ oid: number }>(
        sql`select 'mixto_turns.first_owner_turn'::regclass::oid::int as oid`,
      )
    ).rows[0]?.oid;
    try {
      await other.transaction(async (tx) => {
        await tx.execute(sql.raw(`set local role ${role}`));
        const turn = '"mixto_turns"."first_owner_turn"';
        const attempts = [
          ...["exclusive", "access exclusive", "share row exclusive", "row share"].map(
            (mode) => `lock table ${turn} in ${mode} mode`,
          ),
          `prepare a as delete from ${turn}`,
          `prepare b as select 1 from ${turn} for update`,
          `prepare c as update ${turn} set id = 1`,
          `select 1 from ${turn} for update`,
          `comment on table ${turn} is 'x'`,
        ];
        for (const attempt of attempts) {
          const run = tx.transaction((inner) => inner.execute(sql.raw(attempt)));
          await expect(run).rejects.toSatisfy((e) => sqlState(e) === "42501");
        }
        // By its internal number, the table is indeed reached with the size functions, and it leaves
        // nothing.
        await tx.execute(sql`select pg_relation_size(${turnOid}::oid)`);
        const left = await tx.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_locks
          where pid = pg_backend_pid() and relation = ${turnOid}::oid
            and mode <> 'AccessShareLock'`);
        expect(left.rows[0]?.n).toBe(0);
      });
    } finally {
      await closeDatabase(other);
      await t.db.execute(sql.raw(`drop role if exists ${role}`));
    }
  });

  it("un rol sin permisos que deja tomada la tabla de usuarios no hace esperar al formulario", async () => {
    // Measured: with `prepare`, a role without permissions takes `row exclusive` or `row share` on
    // a `public` table and holds it until its transaction ends. That is why the turn does not go on
    // `user`.
    const role = `mixto_sin_permisos_${Date.now().toString(36)}`;
    await t.db.execute(sql.raw(`create role ${role} nologin`));
    const other = otherSession();
    let release: () => void = () => {};
    const mayEnd = new Promise<void>((resolve) => {
      release = resolve;
    });
    let taken: () => void = () => {};
    const takenOnce = new Promise<void>((resolve) => {
      taken = resolve;
    });
    const holder = other.transaction(async (tx) => {
      await tx.execute(sql.raw(`set local role ${role}`));
      await tx.execute(sql.raw(`prepare a as delete from "user"`));
      await tx.execute(sql.raw(`prepare b as select 1 from "user" for update`));
      await tx.execute(sql.raw(`prepare c as update "workspace" set name = 'x'`));
      taken();
      await mayEnd;
    });
    try {
      await takenOnce;
      const held = await t.db.execute<{ n: number }>(sql`
        select count(*)::int as n from pg_locks
        where locktype = 'relation' and granted and relation = 'public.user'::regclass
          and mode in ('RowExclusiveLock', 'RowShareLock')`);
      expect(held.rows[0]?.n).toBeGreaterThan(0);
      const result = await createFirstOwner(t.db, {
        workspace: settings("huerto"),
        createOwner: (tx) => insertUser(tx, "ana@ejemplo.test"),
      });
      expect(result.workspaceSlug).toBe("huerto");
    } finally {
      release();
      await holder.catch(() => {});
      await closeDatabase(other);
      await t.db.execute(sql.raw(`drop role if exists ${role}`));
    }
  });
});
