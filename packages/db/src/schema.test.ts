import { factoryTheme, resolveStoredTheme, themeDocument, uuidv7 } from "@mixto/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDatabase, createDatabase, type Database } from "./client";
import { runMigrations } from "./migrate";
import {
  agentGrant,
  auditLog,
  connection,
  connectionSecret,
  connectionSecretContext,
  dataset,
  datasetColumnClass,
  datasetDraft,
  datasetRowPolicy,
  datasetVersion,
  F0_TABLES,
  F1_TABLES,
  F2_TABLES,
  F2B_TABLES,
  F3_TABLES,
  F4_TABLES,
  F5A_TABLES,
  fileUpload,
  fileUploadGc,
  fileUploadPart,
  group,
  groupMember,
  invitation,
  job,
  jobRun,
  member,
  passwordReset,
  queryJob,
  theme,
  user,
  userAttribute,
  userAttributeValue,
  workspace,
} from "./schema";
import { ensureDefaultTheme } from "./seed";
import { createTestDatabase, type TestDatabase } from "./test-database";

/** Versioned migrations in `packages/db/drizzle`. */
const MIGRATION_COUNT = 53;

let t: TestDatabase;
let db: Database;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

async function newWorkspace(slug = `ws-${Math.floor(Math.random() * 1e9)}`) {
  const [w] = await db
    .insert(workspace)
    .values({
      slug,
      name: "Prueba",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XXX",
      weekStart: 1,
    })
    .returning();
  if (!w) throw new Error("no workspace");
  return w;
}

async function newUser() {
  const [u] = await db
    .insert(user)
    .values({ name: "Persona de prueba", email: `p${uuidv7()}@example.test` })
    .returning();
  if (!u) throw new Error("no user");
  return u;
}

async function rowCount(table: string, workspaceId: string): Promise<number> {
  const r = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(table)} where workspace_id = ${workspaceId}`,
  );
  return r.rows[0]?.n ?? -1;
}

/** Runs a query that must fail and returns the database message. */
async function failure(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const e = error as { cause?: { message?: string }; message: string };
    return e.cause?.message ?? e.message;
  }
  throw new Error("expected the query to fail");
}

describe("migraciones", () => {
  it("dejan exactamente las tablas de F0, F1, F2, F2b, F3, F4 y F5a", async () => {
    const r = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
    );
    expect(r.rows.map((x) => x.table_name).sort()).toEqual(
      [
        ...F0_TABLES,
        ...F1_TABLES,
        ...F2_TABLES,
        ...F2B_TABLES,
        ...F3_TABLES,
        ...F4_TABLES,
        ...F5A_TABLES,
      ].sort(),
    );
  });

  it("se pueden correr de nuevo sin efecto", async () => {
    await runMigrations(db);
    const r = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
    );
    expect(r.rows[0]?.n).toBe(MIGRATION_COUNT);
  });

  // Creates a database, migrates it four times at once and deletes it: it is slow work on purpose. Measured
  // with the whole `pnpm test` and the CPU busy: from 4 to 11 s in total (migrating from 2 to 6 s and
  // deleting from 1 to 5 s; alone, 0.2 s), it is not an endless wait. That is why it carries its own deadline
  // (at the end) and not the 5 s one.
  it("varias instancias pueden migrar a la vez sobre una base vacía", async () => {
    const empty = await createTestDatabase({ migrate: false });
    try {
      await Promise.all([
        runMigrations(empty.db),
        runMigrations(empty.db),
        runMigrations(empty.db),
        runMigrations(empty.db),
      ]);
      const r = await empty.db.execute<{ n: number }>(
        sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
      );
      expect(r.rows[0]?.n).toBe(MIGRATION_COUNT);
    } finally {
      await empty.drop();
    }
  }, 30_000);

  it("toda clave foránea a workspace borra en cascada", async () => {
    const r = await db.execute<{ table: string; rule: string }>(sql`
      select c.conrelid::regclass::text as table, c.confdeltype as rule
      from pg_constraint c
      where c.contype = 'f' and c.confrelid = 'workspace'::regclass`);
    const tables = r.rows.map((x) => x.table.replaceAll('"', "")).sort();
    expect(tables).toEqual(
      [
        "agent_call",
        "agent_call_limited",
        "agent_call_window",
        "agent_grant",
        "agent_settings",
        "analyst_settings",
        "analyst_turn",
        "audit_log",
        "catalog_snapshot",
        "comparison_rule",
        "connection",
        "connection_secret",
        "data_model",
        "data_model_draft",
        "data_model_verification",
        "data_model_version",
        "data_request",
        "dataset",
        "dataset_column_class",
        "dataset_copy",
        "dataset_draft",
        "dataset_row_policy",
        "dataset_saved",
        "dataset_version",
        "file_upload",
        "file_upload_gc",
        "file_upload_part",
        "group",
        "group_member",
        "invitation",
        "job",
        "materialization",
        "member",
        "page",
        "page_open",
        "page_version",
        "password_reset",
        "query_job",
        "query_run",
        "query_run_prune_day",
        "theme",
        "user_attribute",
        "user_attribute_value",
        "user_page_state",
        "user_page_favorite",
      ].sort(),
    );
    expect(r.rows.every((x) => x.rule === "c")).toBe(true);
  });
});

describe("espacio de trabajo", () => {
  it("rechaza moneda, slug o inicio de semana inválidos", async () => {
    const base = { name: "x", timezone: "Etc/UTC", locale: "es", weekStart: 1 };
    expect(
      await failure(() => db.insert(workspace).values({ ...base, slug: "ok-1", currency: "usd" })),
    ).toMatch(/workspace_currency_check/);
    expect(
      await failure(() =>
        db.insert(workspace).values({ ...base, slug: "Mal Slug", currency: "XXX" }),
      ),
    ).toMatch(/workspace_slug_check/);
    expect(
      await failure(() =>
        db.insert(workspace).values({ ...base, slug: "ok-2", currency: "XXX", weekStart: 8 }),
      ),
    ).toMatch(/workspace_week_start_check/);
  });

  it("al borrarlo se va todo lo suyo en cascada, auditoría incluida", async () => {
    const w = await newWorkspace();
    const u = await newUser();
    await db.insert(member).values({ workspaceId: w.id, userId: u.id, role: "owner" });
    const [g] = await db.insert(group).values({ workspaceId: w.id, name: "Equipo" }).returning();
    if (!g) throw new Error("no group");
    await db.insert(groupMember).values({ workspaceId: w.id, groupId: g.id, userId: u.id });
    await db.insert(invitation).values({
      workspaceId: w.id,
      email: "invitada@example.test",
      role: "viewer",
      tokenHash: `h-${uuidv7()}`,
      expiresAt: new Date(Date.now() + 86_400_000),
      invitedBy: u.id,
    });
    await ensureDefaultTheme(db, w.id);
    await db
      .insert(job)
      .values({ workspaceId: w.id, kind: "x", schedule: "* * * * *", nextRunAt: new Date() });
    await db
      .insert(auditLog)
      .values({ workspaceId: w.id, actorId: u.id, action: "x", entityType: "y" });

    const tables = ["member", "group", "group_member", "invitation", "theme", "job", "audit_log"];
    for (const table of tables) expect(await rowCount(table, w.id)).toBe(1);

    await db.delete(workspace).where(eq(workspace.id, w.id));
    for (const table of tables) expect(await rowCount(table, w.id)).toBe(0);
    // The person still exists: identity does not belong to the workspace.
    expect(await db.select().from(user).where(eq(user.id, u.id))).toHaveLength(1);
  });
});

describe("auditoría", () => {
  it("es solo inserción: rechaza UPDATE, DELETE y TRUNCATE", async () => {
    const w = await newWorkspace();
    const [row] = await db
      .insert(auditLog)
      .values({
        workspaceId: w.id,
        action: "workspace.update",
        entityType: "workspace",
        after: { a: 1 },
      })
      .returning();
    if (!row) throw new Error("no audit row");
    expect(
      await failure(() =>
        db.update(auditLog).set({ action: "otra" }).where(eq(auditLog.id, row.id)),
      ),
    ).toMatch(/append-only: UPDATE/);
    expect(await failure(() => db.delete(auditLog).where(eq(auditLog.id, row.id)))).toMatch(
      /append-only: DELETE/,
    );
    expect(await failure(() => db.execute(sql`truncate audit_log`))).toMatch(
      /append-only: TRUNCATE/,
    );
    expect(await rowCount("audit_log", w.id)).toBe(1);
  });

  it("al borrar a una persona, sus filas quedan sin autor y nada más cambia", async () => {
    const w = await newWorkspace();
    const u = await newUser();
    const [row] = await db
      .insert(auditLog)
      .values({ workspaceId: w.id, actorId: u.id, action: "member.add", entityType: "member" })
      .returning();
    if (!row) throw new Error("no audit row");
    // Directly the author cannot be removed.
    expect(
      await failure(() =>
        db.update(auditLog).set({ actorId: null }).where(eq(auditLog.id, row.id)),
      ),
    ).toMatch(/append-only: UPDATE/);

    await db.delete(user).where(eq(user.id, u.id));
    const [after] = await db.select().from(auditLog).where(eq(auditLog.id, row.id));
    expect(after).toEqual({ ...row, actorId: null });
  });
});

describe("grupos", () => {
  it("un grupo solo admite miembros de su mismo espacio", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    const u = await newUser();
    await db.insert(member).values({ workspaceId: a.id, userId: u.id, role: "viewer" });
    await db.insert(member).values({ workspaceId: b.id, userId: u.id, role: "viewer" });
    const [g] = await db.insert(group).values({ workspaceId: a.id, name: "Equipo" }).returning();
    if (!g) throw new Error("no group");
    // The group belongs to workspace A: it cannot be noted with workspace B.
    expect(
      await failure(() =>
        db.insert(groupMember).values({ workspaceId: b.id, groupId: g.id, userId: u.id }),
      ),
    ).toMatch(/group_member_same_workspace_group_fk/);
    // Whoever is not a member of the workspace does not get into its groups.
    const outsider = await newUser();
    expect(
      await failure(() =>
        db.insert(groupMember).values({ workspaceId: a.id, groupId: g.id, userId: outsider.id }),
      ),
    ).toMatch(/group_member_is_member_fk/);
  });

  it("al quitar a alguien del espacio sale también de sus grupos", async () => {
    const w = await newWorkspace();
    const u = await newUser();
    await db.insert(member).values({ workspaceId: w.id, userId: u.id, role: "viewer" });
    const [g] = await db.insert(group).values({ workspaceId: w.id, name: "Equipo" }).returning();
    if (!g) throw new Error("no group");
    await db.insert(groupMember).values({ workspaceId: w.id, groupId: g.id, userId: u.id });
    expect(await rowCount("group_member", w.id)).toBe(1);

    await db.delete(member).where(eq(member.userId, u.id));
    expect(await rowCount("group_member", w.id)).toBe(0);
    expect(await rowCount("group", w.id)).toBe(1);
  });
});

describe("conexión", () => {
  it("un corte de una conexión en reposo se avisa y no tumba el proceso", async () => {
    const errors: Error[] = [];
    const other = createDatabase(t.url, { poolMax: 1, onPoolError: (e) => errors.push(e) });
    try {
      expect(() => other.$client.emit("error", new Error("connection terminated"))).not.toThrow();
      expect(errors.map((e) => e.message)).toEqual(["connection terminated"]);
    } finally {
      await closeDatabase(other);
    }
  });
});

describe("tareas", () => {
  it("una corrida fallida tiene que decir por qué y una terminada no puede seguir corriendo", async () => {
    const [j] = await db
      .insert(job)
      .values({ kind: "heartbeat", schedule: "* * * * *", nextRunAt: new Date() })
      .returning();
    if (!j) throw new Error("no job");
    expect(
      await failure(() =>
        db.insert(jobRun).values({ jobId: j.id, status: "failed", finishedAt: new Date() }),
      ),
    ).toMatch(/job_run_failed_has_error_check/);
    expect(
      await failure(() =>
        db.insert(jobRun).values({ jobId: j.id, status: "running", finishedAt: new Date() }),
      ),
    ).toMatch(/job_run_finished_check/);
    expect(
      await failure(() => db.insert(jobRun).values({ jobId: j.id, status: "succeeded" })),
    ).toMatch(/job_run_finished_check/);
    const [ok] = await db
      .insert(jobRun)
      .values({ jobId: j.id, status: "failed", finishedAt: new Date(), error: "timeout" })
      .returning();
    expect(ok?.status).toBe("failed");
  });

  it("una tarea no puede tener dos corridas abiertas a la vez", async () => {
    const [j] = await db
      .insert(job)
      .values({ kind: "larga", schedule: "every 1m", nextRunAt: new Date() })
      .returning();
    if (!j) throw new Error("no job");
    const [first] = await db.insert(jobRun).values({ jobId: j.id }).returning();
    if (!first) throw new Error("no run");
    expect(await failure(() => db.insert(jobRun).values({ jobId: j.id }))).toMatch(
      /job_run_one_open_idx/,
    );
    // On closing the first, the task can open another: the closed ones do not count.
    await db
      .update(jobRun)
      .set({ status: "succeeded", finishedAt: new Date() })
      .where(eq(jobRun.id, first.id));
    const [second] = await db.insert(jobRun).values({ jobId: j.id }).returning();
    expect(second?.status).toBe("running");
  });
});

describe("tema semilla", () => {
  it("crea un solo tema por defecto, válido, con claro y oscuro", async () => {
    const w = await newWorkspace();
    const first = await ensureDefaultTheme(db, w.id);
    const second = await ensureDefaultTheme(db, w.id);
    expect(second).toBe(first);
    const rows = await db.select().from(theme).where(eq(theme.workspaceId, w.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isDefault).toBe(true);
    expect(rows[0]?.tokens).toMatchObject({ schemaVersion: themeDocument.currentVersion });
    // It is seeded without differences: the workspace follows the factory theme.
    const stored = themeDocument.parse(rows[0]?.tokens).value;
    expect(stored).toEqual({});
    expect(resolveStoredTheme(stored)).toEqual(factoryTheme);
  });

  it("la base no admite dos temas por defecto en un espacio", async () => {
    const w = await newWorkspace();
    await ensureDefaultTheme(db, w.id);
    expect(
      await failure(() =>
        db.insert(theme).values({ workspaceId: w.id, name: "Otro", tokens: {}, isDefault: true }),
      ),
    ).toMatch(/theme_one_default_idx/);
  });
});

describe("llaves de los agentes", () => {
  it("la base solo acepta una huella de una persona del espacio, con vencimiento posterior", async () => {
    const [w, userId, otherId] = [uuidv7(), uuidv7(), uuidv7()];
    await db.insert(user).values([
      { id: userId, email: "llave@example.test", name: "Llave" },
      { id: otherId, email: "ajena@example.test", name: "Ajena" },
    ]);
    await db.insert(workspace).values({
      id: w,
      slug: "llaves",
      name: "Llaves",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XTS",
      weekStart: 1,
    });
    await db.insert(member).values({ workspaceId: w, userId, role: "viewer" });
    const good = {
      workspaceId: w,
      userId,
      name: "Asistente",
      scope: "data" as const,
      secretHash: "0".repeat(64),
      secretEnding: "abcd",
      expiresAt: sql`now() + interval '1 day'`,
    };
    const bad = {
      "la llave en vez de su huella": { secretHash: `mixto_key_${"A".repeat(43)}` },
      "más letras que las cuatro últimas": { secretEnding: "abcde" },
      "sin nombre": { name: "" },
      "ya vencida al nacer": { expiresAt: sql`now() - interval '1 day'` },
      "revocada por alguien pero sin hora": { revokedBy: userId },
      "de alguien que no es miembro": { userId: otherId },
    };
    for (const [why, change] of Object.entries(bad)) {
      await expect(db.insert(agentGrant).values({ ...good, ...change }), why).rejects.toThrow();
    }
    await expect(
      db.execute(sql`
        insert into agent_grant (id, workspace_id, user_id, name, scope, secret_hash, secret_ending, expires_at)
        values (${uuidv7()}, ${w}, ${userId}, 'x', 'todo', ${"1".repeat(64)}, 'abcd', now() + interval '1 day')`),
    ).rejects.toThrow();
    await db.insert(agentGrant).values(good);
    await expect(db.insert(agentGrant).values(good), "dos con la misma huella").rejects.toThrow();
    await db.delete(member).where(eq(member.userId, userId));
    expect(await db.select().from(agentGrant)).toEqual([]);
  });
});

describe("enlaces para cambiar la contraseña", () => {
  const person = async (email: string) => {
    const id = uuidv7();
    await db.insert(user).values({ id, email, name: email });
    return id;
  };
  const soon = () => new Date(Date.now() + 60_000);

  it("cada persona tiene a lo más uno, y dos enlaces no comparten token", async () => {
    const userId = await person("uno@example.test");
    const otherId = await person("dos@example.test");
    await db
      .insert(passwordReset)
      .values({ userId, tokenHash: "hash-a", origin: "email", expiresAt: soon() });
    await expect(
      db
        .insert(passwordReset)
        .values({ userId, tokenHash: "hash-b", origin: "email", expiresAt: soon() }),
    ).rejects.toThrow();
    await expect(
      db
        .insert(passwordReset)
        .values({ userId: otherId, tokenHash: "hash-a", origin: "email", expiresAt: soon() }),
    ).rejects.toThrow();
  });

  it("el origen es uno de los conocidos, y el de un administrador dice su espacio", async () => {
    const userId = await person("tres@example.test");
    await expect(
      db.execute(sql`
        insert into password_reset (id, user_id, token_hash, origin, expires_at)
        values (${uuidv7()}, ${userId}, 'hash-c', 'otro', now())`),
    ).rejects.toThrow();
    await expect(
      db
        .insert(passwordReset)
        .values({ userId, tokenHash: "hash-d", origin: "admin", expiresAt: soon() }),
    ).rejects.toThrow();
    // The one generated by whoever operates the installation has no author or workspace (migration
    // 0008).
    await db
      .insert(passwordReset)
      .values({ userId, tokenHash: "hash-f", origin: "operator", expiresAt: soon() });
  });

  it("se va con la persona, y pierde a quien lo generó si esa persona se borra", async () => {
    const userId = await person("cuatro@example.test");
    const adminId = await person("cinco@example.test");
    const workspaceId = uuidv7();
    await db.insert(workspace).values({
      id: workspaceId,
      slug: "enlaces",
      name: "Enlaces",
      timezone: "Etc/UTC",
      locale: "es",
      currency: "XTS",
      weekStart: 1,
    });
    await db.insert(passwordReset).values({
      userId,
      tokenHash: "hash-e",
      origin: "admin",
      createdBy: adminId,
      workspaceId,
      expiresAt: soon(),
    });
    await db.delete(user).where(eq(user.id, adminId));
    const [row] = await db.select().from(passwordReset).where(eq(passwordReset.userId, userId));
    expect(row?.createdBy).toBeNull();
    await db.delete(user).where(eq(user.id, userId));
    expect(
      await db.select().from(passwordReset).where(eq(passwordReset.userId, userId)),
    ).toHaveLength(0);
  });
});

describe("conexiones y sus secretos", () => {
  /**
   * A text with the shape of a sealed one, without being one: the database looks at the shape, not
   * at whether it opens.
   */
  const sealedLike = (keyId: string) => `mxs1.${keyId}.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB`;

  async function newConnection(workspaceId: string, name = `Fuente ${uuidv7()}`) {
    const [c] = await db
      .insert(connection)
      .values({ workspaceId, name, connectorId: "prueba", settingsVersion: 1, config: {} })
      .returning();
    if (!c) throw new Error("no connection");
    return c;
  }

  it("un secreto solo se guarda sellado, y su llave es la que dice el sellado", async () => {
    const w = await newWorkspace();
    const c = await newConnection(w.id);
    const row = { workspaceId: w.id, connectionId: c.id, field: "password" };
    expect(
      await failure(() =>
        db.insert(connectionSecret).values({ ...row, value: "clave-legible-1", keyId: "k1" }),
      ),
    ).toMatch(/connection_secret_sealed_check/);
    expect(
      await failure(() =>
        db.insert(connectionSecret).values({ ...row, value: sealedLike("k1"), keyId: "k2" }),
      ),
    ).toMatch(/connection_secret_sealed_check/);
    await db.insert(connectionSecret).values({ ...row, value: sealedLike("k1"), keyId: "k1" });
  });

  it("un secreto no puede ser de una conexión de otro espacio", async () => {
    const mine = await newWorkspace();
    const other = await newWorkspace();
    const c = await newConnection(other.id);
    expect(
      await failure(() =>
        db.insert(connectionSecret).values({
          workspaceId: mine.id,
          connectionId: c.id,
          field: "password",
          value: sealedLike("k1"),
          keyId: "k1",
        }),
      ),
    ).toMatch(/connection_secret_connection_fk/);
  });

  it("el nombre no se repite en el espacio, sin importar mayúsculas, y sí en otro espacio", async () => {
    const w = await newWorkspace();
    const other = await newWorkspace();
    await newConnection(w.id, "Ventas");
    expect(await failure(() => newConnection(w.id, "VENTAS"))).toMatch(
      /connection_workspace_name_idx/,
    );
    await newConnection(other.id, "Ventas");
    expect(await failure(() => newConnection(w.id, ""))).toMatch(/connection_name_check/);
  });

  it("la última prueba guarda cuándo y si pasó, las dos juntas", async () => {
    const w = await newWorkspace();
    const c = await newConnection(w.id);
    expect(
      await failure(() =>
        db.update(connection).set({ lastTestOk: true }).where(eq(connection.id, c.id)),
      ),
    ).toMatch(/connection_last_test_check/);
    await db
      .update(connection)
      .set({ lastTestOk: false, lastTestedAt: new Date() })
      .where(eq(connection.id, c.id));
  });

  it("los secretos se van con su conexión, y todo se va con el espacio", async () => {
    const w = await newWorkspace();
    const kept = await newConnection(w.id);
    const gone = await newConnection(w.id);
    for (const c of [kept, gone]) {
      await db.insert(connectionSecret).values({
        workspaceId: w.id,
        connectionId: c.id,
        field: "password",
        value: sealedLike("k1"),
        keyId: "k1",
      });
    }
    await db.delete(connection).where(eq(connection.id, gone.id));
    expect(await rowCount("connection_secret", w.id)).toBe(1);
    await db.delete(workspace).where(eq(workspace.id, w.id));
    expect(await rowCount("connection", w.id)).toBe(0);
    expect(await rowCount("connection_secret", w.id)).toBe(0);
  });

  it("el contexto del sellado nombra espacio, conexión y campo", () => {
    expect(connectionSecretContext("w1", "c1", "password")).toBe(
      "workspace/w1/connection/c1/password",
    );
  });
});

describe("datasets, versiones y borradores", () => {
  const definition = { schemaVersion: 1, parameters: [], columns: [] };

  async function setup() {
    const w = await newWorkspace();
    const [c] = await db
      .insert(connection)
      .values({
        workspaceId: w.id,
        name: `Fuente ${uuidv7()}`,
        connectorId: "prueba",
        settingsVersion: 1,
        config: {},
      })
      .returning();
    if (!c) throw new Error("no connection");
    return { w, c };
  }

  async function newDataset(
    workspaceId: string,
    connectionId: string,
    name = `Ventas ${uuidv7()}`,
  ) {
    const [d] = await db.insert(dataset).values({ workspaceId, connectionId, name }).returning();
    if (!d) throw new Error("no dataset");
    return d;
  }

  async function newVersion(workspaceId: string, datasetId: string, number: number) {
    const [v] = await db
      .insert(datasetVersion)
      .values({ workspaceId, datasetId, number, queryText: `select ${number}`, definition })
      .returning();
    if (!v) throw new Error("no version");
    return v;
  }

  it("el nombre no se repite en una carpeta, sin mirar mayúsculas, pero sí entre carpetas", async () => {
    const { w, c } = await setup();
    await db.insert(dataset).values({ workspaceId: w.id, connectionId: c.id, name: "Ventas" });
    expect(
      await failure(() =>
        db.insert(dataset).values({ workspaceId: w.id, connectionId: c.id, name: "VENTAS" }),
      ),
    ).toMatch(/dataset_workspace_folder_name_idx/);
    await db
      .insert(dataset)
      .values({ workspaceId: w.id, connectionId: c.id, name: "Ventas", folder: "Mensual" });
    expect(
      await failure(() =>
        db
          .insert(dataset)
          .values({ workspaceId: w.id, connectionId: c.id, name: "ventas", folder: "mensual" }),
      ),
    ).toMatch(/dataset_workspace_folder_name_idx/);
    expect(
      await failure(() =>
        db.insert(dataset).values({ workspaceId: w.id, connectionId: c.id, name: "" }),
      ),
    ).toMatch(/dataset_name_check/);
  });

  it("la conexión es del mismo espacio, y no se borra mientras la use un dataset", async () => {
    const { w, c } = await setup();
    const other = await newWorkspace();
    expect(
      await failure(() =>
        db.insert(dataset).values({ workspaceId: other.id, connectionId: c.id, name: "X" }),
      ),
    ).toMatch(/dataset_connection_fk/);
    const d = await newDataset(w.id, c.id);
    expect(await failure(() => db.delete(connection).where(eq(connection.id, c.id)))).toMatch(
      /dataset_connection_fk/,
    );
    await db.delete(dataset).where(eq(dataset.id, d.id));
    await db.delete(connection).where(eq(connection.id, c.id));
  });

  it("una versión guardada no se cambia ni se borra, y se va con su dataset", async () => {
    const { w, c } = await setup();
    const d = await newDataset(w.id, c.id);
    const v1 = await newVersion(w.id, d.id, 1);
    expect(
      await failure(() =>
        db
          .update(datasetVersion)
          .set({ queryText: "select 2" })
          .where(eq(datasetVersion.id, v1.id)),
      ),
    ).toMatch(/immutable/);
    expect(
      await failure(() => db.delete(datasetVersion).where(eq(datasetVersion.id, v1.id))),
    ).toMatch(/immutable/);
    expect(await failure(() => db.execute(sql`truncate table dataset_version cascade`))).toMatch(
      /immutable/,
    );
    // The published one can be pointed to, and deleting the dataset takes all its own with it.
    await db.update(dataset).set({ publishedVersionId: v1.id }).where(eq(dataset.id, d.id));
    await db.delete(dataset).where(eq(dataset.id, d.id));
    expect(await rowCount("dataset_version", w.id)).toBe(0);
  });

  it("al borrar a quien guardó una versión, la versión sigue con la autora vacía y nada más cambia", async () => {
    const { w, c } = await setup();
    const d = await newDataset(w.id, c.id);
    const [author] = await db
      .insert(user)
      .values({ name: "Autora", email: `a${uuidv7()}@example.test` })
      .returning();
    if (!author) throw new Error("no user");
    const [v] = await db
      .insert(datasetVersion)
      .values({
        workspaceId: w.id,
        datasetId: d.id,
        number: 1,
        queryText: "select 1",
        definition,
        authorId: author.id,
        note: "primera",
      })
      .returning();
    if (!v) throw new Error("no version");
    await db.update(dataset).set({ publishedVersionId: v.id }).where(eq(dataset.id, d.id));
    // Emptying the author by hand is still forbidden: it only happens when deleting the person does
    // it.
    expect(
      await failure(() =>
        db.update(datasetVersion).set({ authorId: null }).where(eq(datasetVersion.id, v.id)),
      ),
    ).toMatch(/immutable/);
    await db.delete(user).where(eq(user.id, author.id));
    const [after] = await db.select().from(datasetVersion).where(eq(datasetVersion.id, v.id));
    expect(after).toEqual({ ...v, authorId: null });
  });

  it("el número de versión no se repite y las reglas del texto y del documento se cumplen", async () => {
    const { w, c } = await setup();
    const d = await newDataset(w.id, c.id);
    await newVersion(w.id, d.id, 1);
    expect(await failure(() => newVersion(w.id, d.id, 1))).toMatch(/dataset_version_number_unique/);
    expect(await failure(() => newVersion(w.id, d.id, 0))).toMatch(/dataset_version_number_check/);
    const base = { workspaceId: w.id, datasetId: d.id, number: 2, definition };
    expect(
      await failure(() => db.insert(datasetVersion).values({ ...base, queryText: "" })),
    ).toMatch(/dataset_version_query_check/);
    expect(
      await failure(() =>
        db
          .insert(datasetVersion)
          .values({ ...base, queryText: "select 1", definition: { parameters: [] } }),
      ),
    ).toMatch(/dataset_version_definition_check/);
  });

  it("el aviso de cambio de esquema, si está, lleva su versión de esquema", async () => {
    const { w, c } = await setup();
    const d = await newDataset(w.id, c.id);
    const change = (schemaChange: unknown) =>
      db.update(dataset).set({ schemaChange }).where(eq(dataset.id, d.id));
    await change({ schemaVersion: 1, versionNumber: 1, detectedAt: "x", changes: [] });
    await change(null);
    expect(await failure(() => change({ versionNumber: 1 }))).toMatch(
      /dataset_schema_change_check/,
    );
    expect(await failure(() => change([]))).toMatch(/dataset_schema_change_check/);
  });

  it("la política de caché es entera o no está, en el dataset y en la conexión", async () => {
    const { w, c } = await setup();
    const d = await newDataset(w.id, c.id);
    const onDataset = (set: Partial<typeof dataset.$inferInsert>) =>
      db.update(dataset).set(set).where(eq(dataset.id, d.id));
    const onConnection = (set: Partial<typeof connection.$inferInsert>) =>
      db.update(connection).set(set).where(eq(connection.id, c.id));
    const none = { cachePolicy: null, cacheSeconds: null, cacheDailyAt: null };
    for (const apply of [onDataset, onConnection]) {
      const check =
        apply === onDataset ? /dataset_cache_policy_check/ : /connection_cache_policy_check/;
      // The ones that are valid.
      await apply({ cachePolicy: "none" });
      await apply({ cachePolicy: "manual" });
      await apply({ ...none, cachePolicy: "duration", cacheSeconds: 1 });
      await apply({ ...none, cachePolicy: "duration", cacheSeconds: 31_536_000 });
      await apply({ ...none, cachePolicy: "daily_at", cacheDailyAt: "23:59" });
      await apply(none);
      // The ones that are not: a type that does not exist, data missing or in excess, and values
      // out of range.
      for (const bad of [
        { cachePolicy: "siempre" },
        { cachePolicy: "duration" },
        { cachePolicy: "duration", cacheSeconds: 0 },
        { cachePolicy: "duration", cacheSeconds: 31_536_001 },
        { cachePolicy: "duration", cacheSeconds: 5, cacheDailyAt: "06:00" },
        { cachePolicy: "daily_at" },
        { cachePolicy: "daily_at", cacheDailyAt: "24:00" },
        { cachePolicy: "daily_at", cacheDailyAt: "6:00" },
        { cachePolicy: "manual", cacheSeconds: 5 },
        { cachePolicy: "none", cacheDailyAt: "06:00" },
        { cachePolicy: null, cacheSeconds: 5 },
        { cachePolicy: null, cacheDailyAt: "06:00" },
      ]) {
        expect(await failure(() => apply({ ...none, ...bad }))).toMatch(check);
      }
    }
  });

  it("servir lo vencido va de un segundo a siete días, o no está (tarea 31)", async () => {
    const { w, c } = await setup();
    const d = await newDataset(w.id, c.id);
    const set = (cacheStaleSeconds: number | null) =>
      db.update(dataset).set({ cacheStaleSeconds }).where(eq(dataset.id, d.id));
    for (const ok of [1, 3600, 604_800, null]) await set(ok);
    for (const bad of [0, -1, 604_801]) {
      expect(await failure(() => set(bad)), String(bad)).toMatch(/dataset_cache_stale_check/);
    }
  });

  it("de un refresco por llave, solo uno puede estar en cola o corriendo (tarea 31)", async () => {
    const { w, c } = await setup();
    const u = await newUser();
    const job = (refreshKey: string | null, status: "queued" | "running" | "failed" = "queued") =>
      db.insert(queryJob).values({
        workspaceId: w.id,
        userId: u.id,
        origin: "page",
        connectionId: c.id,
        request: status === "failed" ? null : "sellado",
        requestVersion: 4,
        status,
        refreshKey,
        ...(status === "failed" ? { finishedAt: new Date() } : {}),
      });
    const key = "a".repeat(64);
    await job(key);
    // Another of the same key, queued or running, clashes.
    expect(await failure(() => job(key))).toMatch(/query_job_refresh_pending_idx/);
    expect(await failure(() => job(key, "running"))).toMatch(/query_job_refresh_pending_idx/);
    // Another key, or a query that is not a refresh, do not clash.
    await job("b".repeat(64));
    await job(null);
    await job(null);
    // Those that already finished do not count: they stay to look at how the last one ended.
    await job(key, "failed");
    await job(key, "failed");
    // And the same value in another workspace is another key.
    const { w: w2, c: c2 } = await setup();
    await db.insert(queryJob).values({
      workspaceId: w2.id,
      userId: u.id,
      origin: "page",
      connectionId: c2.id,
      request: "sellado",
      requestVersion: 4,
      refreshKey: key,
    });
  });

  it("la versión publicada y la base de un borrador son de este dataset", async () => {
    const { w, c } = await setup();
    const a = await newDataset(w.id, c.id);
    const b = await newDataset(w.id, c.id);
    const vb = await newVersion(w.id, b.id, 1);
    expect(
      await failure(() =>
        db.update(dataset).set({ publishedVersionId: vb.id }).where(eq(dataset.id, a.id)),
      ),
    ).toMatch(/dataset_published_version_fk/);
    const author = (
      await db
        .insert(user)
        .values({ name: "Edita", email: `e${uuidv7()}@example.test` })
        .returning()
    )[0];
    if (!author) throw new Error("no user");
    expect(
      await failure(() =>
        db.insert(datasetDraft).values({
          workspaceId: w.id,
          datasetId: a.id,
          userId: author.id,
          baseVersionId: vb.id,
          queryText: "",
          definition,
          revision: 1,
        }),
      ),
    ).toMatch(/dataset_draft_base_version_fk/);
  });

  it("hay un borrador por persona, y se va con la persona o con el dataset", async () => {
    const { w, c } = await setup();
    const d = await newDataset(w.id, c.id);
    const [p1, p2] = await Promise.all(
      ["uno", "dos"].map(async (n) => {
        const [u] = await db
          .insert(user)
          .values({ name: n, email: `${n}${uuidv7()}@example.test` })
          .returning();
        if (!u) throw new Error("no user");
        return u;
      }),
    );
    if (!p1 || !p2) throw new Error("no users");
    const draft = (userId: string) => ({
      workspaceId: w.id,
      datasetId: d.id,
      userId,
      queryText: "select 1",
      definition,
      revision: 1,
    });
    await db.insert(datasetDraft).values(draft(p1.id));
    await db.insert(datasetDraft).values(draft(p2.id));
    expect(await failure(() => db.insert(datasetDraft).values(draft(p1.id)))).toMatch(
      /dataset_draft_dataset_id_user_id_pk/,
    );
    expect(
      await failure(() => db.insert(datasetDraft).values({ ...draft(p1.id), revision: 0 })),
    ).not.toBe("");
    await db.delete(user).where(eq(user.id, p2.id));
    expect(await rowCount("dataset_draft", w.id)).toBe(1);
    await db.delete(workspace).where(eq(workspace.id, w.id));
    expect(await rowCount("dataset_draft", w.id)).toBe(0);
    expect(await rowCount("dataset", w.id)).toBe(0);
  });
});

describe("acceso a datos: atributos, valores, políticas de fila y clases de columna", () => {
  /** A workspace with a member person, a group, a dataset and an attribute. */
  async function setup() {
    const w = await newWorkspace();
    const u = await newUser();
    await db.insert(member).values({ workspaceId: w.id, userId: u.id, role: "editor" });
    const [g] = await db.insert(group).values({ workspaceId: w.id, name: "Zona" }).returning();
    const [c] = await db
      .insert(connection)
      .values({
        workspaceId: w.id,
        name: `Fuente ${uuidv7()}`,
        connectorId: "prueba",
        settingsVersion: 1,
        config: {},
      })
      .returning();
    if (!g || !c) throw new Error("no group or connection");
    const [d] = await db
      .insert(dataset)
      .values({ workspaceId: w.id, connectionId: c.id, name: `Ventas ${uuidv7()}` })
      .returning();
    const [a] = await db
      .insert(userAttribute)
      .values({ workspaceId: w.id, key: "region", valueType: "text" })
      .returning();
    if (!d || !a) throw new Error("no dataset or attribute");
    return { w, u, g, d, a };
  }

  it("la clave de un atributo es un nombre llano y no se repite en el espacio", async () => {
    const { w } = await setup();
    const attribute = (key: string, valueType: "text" | "number" = "text") =>
      db.insert(userAttribute).values({ workspaceId: w.id, key, valueType });
    expect(await failure(() => attribute("region"))).toMatch(/user_attribute_workspace_key_idx/);
    for (const key of ["Region", "1a", "con espacio", "", "x".repeat(41)]) {
      expect(await failure(() => attribute(key))).toMatch(/user_attribute_key_check/);
    }
    expect(
      await failure(() =>
        db.execute(
          sql`insert into user_attribute (id, workspace_id, key, value_type) values (${uuidv7()}, ${w.id}, 'fecha', 'date')`,
        ),
      ),
    ).toMatch(/user_attribute_type_check/);
    await attribute("sucursales", "number");
    // The same key serves in another workspace.
    const other = await newWorkspace();
    await db
      .insert(userAttribute)
      .values({ workspaceId: other.id, key: "region", valueType: "text" });
  });

  it("un valor es de una persona miembro o de un grupo del espacio, nunca de los dos", async () => {
    const { w, u, g, a } = await setup();
    const base = { workspaceId: w.id, attributeId: a.id };
    const value = (extra: Record<string, unknown>) =>
      db.insert(userAttributeValue).values({ ...base, ...extra });
    await value({ userId: u.id, value: "norte" });
    await value({ groupId: g.id, value: "norte" });
    expect(await failure(() => value({ value: "sur" }))).toMatch(
      /user_attribute_value_subject_check/,
    );
    expect(await failure(() => value({ userId: u.id, groupId: g.id, value: "sur" }))).toMatch(
      /user_attribute_value_subject_check/,
    );
    // Whoever is not a member of this workspace, and a group or an attribute of another, do not get
    // in.
    const stranger = await newUser();
    expect(await failure(() => value({ userId: stranger.id, value: "sur" }))).toMatch(
      /user_attribute_value_member_fk/,
    );
    const other = await newWorkspace();
    const [foreignGroup] = await db
      .insert(group)
      .values({ workspaceId: other.id, name: "Ajeno" })
      .returning();
    const [foreignAttribute] = await db
      .insert(userAttribute)
      .values({ workspaceId: other.id, key: "region", valueType: "text" })
      .returning();
    if (!foreignGroup || !foreignAttribute) throw new Error("no foreign rows");
    expect(await failure(() => value({ groupId: foreignGroup.id, value: "sur" }))).toMatch(
      /user_attribute_value_group_fk/,
    );
    expect(
      await failure(() =>
        db.insert(userAttributeValue).values({
          workspaceId: w.id,
          attributeId: foreignAttribute.id,
          userId: u.id,
          value: "x",
        }),
      ),
    ).toMatch(/user_attribute_value_attribute_fk/);
  });

  it("el comodín va sin valor, un valor va con texto, y ninguno se repite", async () => {
    const { w, u, g, a } = await setup();
    const base = { workspaceId: w.id, attributeId: a.id };
    const value = (extra: Record<string, unknown>) =>
      db.insert(userAttributeValue).values({ ...base, ...extra });
    await value({ userId: u.id, isAll: true });
    await value({ userId: u.id, value: "norte" });
    await value({ groupId: g.id, isAll: true });
    for (const bad of [
      { userId: u.id, isAll: true, value: "norte" },
      { userId: u.id, isAll: false },
      { userId: u.id, value: "" },
      { userId: u.id, value: "x".repeat(201) },
    ]) {
      expect(await failure(() => value(bad))).toMatch(/user_attribute_value_value_check/);
    }
    expect(await failure(() => value({ userId: u.id, isAll: true }))).toMatch(
      /user_attribute_value_user_idx/,
    );
    expect(await failure(() => value({ userId: u.id, value: "norte" }))).toMatch(
      /user_attribute_value_user_idx/,
    );
    expect(await failure(() => value({ groupId: g.id, isAll: true }))).toMatch(
      /user_attribute_value_group_idx/,
    );
  });

  it("los valores se van con la persona que deja el espacio, con el grupo y con el atributo", async () => {
    const { w, u, g, a } = await setup();
    const base = { workspaceId: w.id, attributeId: a.id };
    await db.insert(userAttributeValue).values([
      { ...base, userId: u.id, value: "norte" },
      { ...base, groupId: g.id, value: "sur" },
    ]);
    await db.delete(member).where(eq(member.userId, u.id));
    expect(await rowCount("user_attribute_value", w.id)).toBe(1);
    await db.delete(group).where(eq(group.id, g.id));
    expect(await rowCount("user_attribute_value", w.id)).toBe(0);

    const again = await newUser();
    await db.insert(member).values({ workspaceId: w.id, userId: again.id, role: "viewer" });
    await db.insert(userAttributeValue).values({ ...base, userId: again.id, isAll: true });
    await db.delete(userAttribute).where(eq(userAttribute.id, a.id));
    expect(await rowCount("user_attribute_value", w.id)).toBe(0);
  });

  it("una política de fila es de un dataset y un atributo del mismo espacio, y no se repite", async () => {
    const { w, d, a } = await setup();
    const rule = { workspaceId: w.id, datasetId: d.id, attributeId: a.id, operator: "in" as const };
    await db.insert(datasetRowPolicy).values({ ...rule, columnName: "region" });
    expect(
      await failure(() => db.insert(datasetRowPolicy).values({ ...rule, columnName: "region" })),
    ).toMatch(/dataset_row_policy_rule_idx/);
    expect(
      await failure(() => db.insert(datasetRowPolicy).values({ ...rule, columnName: "" })),
    ).toMatch(/dataset_row_policy_column_check/);
    expect(
      await failure(() =>
        db.execute(
          sql`insert into dataset_row_policy (id, workspace_id, dataset_id, column_name, attribute_id, operator) values (${uuidv7()}, ${w.id}, ${d.id}, 'zona', ${a.id}, 'like')`,
        ),
      ),
    ).toMatch(/dataset_row_policy_operator_check/);
    const other = await newWorkspace();
    const [foreign] = await db
      .insert(userAttribute)
      .values({ workspaceId: other.id, key: "region", valueType: "text" })
      .returning();
    if (!foreign) throw new Error("no foreign attribute");
    expect(
      await failure(() =>
        db
          .insert(datasetRowPolicy)
          .values({ ...rule, attributeId: foreign.id, columnName: "zona" }),
      ),
    ).toMatch(/dataset_row_policy_attribute_fk/);
    expect(
      await failure(() =>
        db.insert(datasetRowPolicy).values({
          ...rule,
          workspaceId: other.id,
          attributeId: foreign.id,
          columnName: "zona",
        }),
      ),
    ).toMatch(/dataset_row_policy_dataset_fk/);
  });

  it("un atributo que una política usa no se borra; la política se va con su dataset", async () => {
    const { w, d, a } = await setup();
    await db.insert(datasetRowPolicy).values({
      workspaceId: w.id,
      datasetId: d.id,
      attributeId: a.id,
      columnName: "region",
      operator: "in",
    });
    expect(await failure(() => db.delete(userAttribute).where(eq(userAttribute.id, a.id)))).toMatch(
      /dataset_row_policy_attribute_fk/,
    );
    await db.delete(dataset).where(eq(dataset.id, d.id));
    expect(await rowCount("dataset_row_policy", w.id)).toBe(0);
    await db.delete(userAttribute).where(eq(userAttribute.id, a.id));
  });

  it("una columna tiene una sola clase, sensible u oculta, y se va con su dataset", async () => {
    const { w, d } = await setup();
    const base = { workspaceId: w.id, datasetId: d.id };
    await db
      .insert(datasetColumnClass)
      .values({ ...base, columnName: "sueldo", class: "sensitive" });
    await db.insert(datasetColumnClass).values({ ...base, columnName: "costo", class: "hidden" });
    expect(
      await failure(() =>
        db.insert(datasetColumnClass).values({ ...base, columnName: "sueldo", class: "hidden" }),
      ),
    ).toMatch(/dataset_column_class_dataset_id_column_name_pk/);
    expect(
      await failure(() =>
        db.execute(
          sql`insert into dataset_column_class (workspace_id, dataset_id, column_name, class) values (${w.id}, ${d.id}, 'nota', 'normal')`,
        ),
      ),
    ).toMatch(/dataset_column_class_class_check/);
    expect(
      await failure(() =>
        db.insert(datasetColumnClass).values({ ...base, columnName: "", class: "hidden" }),
      ),
    ).toMatch(/dataset_column_class_column_check/);
    await db.delete(dataset).where(eq(dataset.id, d.id));
    expect(await rowCount("dataset_column_class", w.id)).toBe(0);
  });

  it("todo se va con el espacio, también un atributo que una política usa", async () => {
    const { w, u, d, a } = await setup();
    await db.insert(userAttributeValue).values({
      workspaceId: w.id,
      attributeId: a.id,
      userId: u.id,
      value: "norte",
    });
    await db.insert(datasetRowPolicy).values({
      workspaceId: w.id,
      datasetId: d.id,
      attributeId: a.id,
      columnName: "region",
      operator: "in",
    });
    await db
      .insert(datasetColumnClass)
      .values({ workspaceId: w.id, datasetId: d.id, columnName: "sueldo", class: "sensitive" });
    await db.delete(workspace).where(eq(workspace.id, w.id));
    for (const table of [
      "user_attribute",
      "user_attribute_value",
      "dataset_row_policy",
      "dataset_column_class",
    ]) {
      expect(await rowCount(table, w.id)).toBe(0);
    }
  });
});

describe("subidas de archivos: trozos inmutables, descarte y recolección", () => {
  it("exige consistencia entre marcas de lectura, descarte, trozos y cola de recolección", async () => {
    const w = await newWorkspace();
    const [c] = await db
      .insert(connection)
      .values({
        workspaceId: w.id,
        name: `Archivos ${uuidv7()}`,
        connectorId: "files",
        settingsVersion: 1,
        config: {},
      })
      .returning();
    if (!c) throw new Error("no connection");
    const [u] = await db
      .insert(fileUpload)
      .values({
        workspaceId: w.id,
        connectionId: c.id,
        fileName: "ventas.csv",
        sizeBytes: 10,
        partSize: 10,
        partCount: 1,
        status: "uploading",
      })
      .returning();
    if (!u) throw new Error("no upload");

    const update = (set: Partial<typeof fileUpload.$inferInsert>) =>
      db.update(fileUpload).set(set).where(eq(fileUpload.id, u.id));
    const now = new Date();
    const later = new Date(now.getTime() + 60_000);
    const claimId = uuidv7();

    // Valid pairs in `file_upload`.
    await update({ leaseCount: 1, leaseUntil: later });
    await update({ leaseCount: 0, leaseUntil: null });
    await update({ discardingAt: now, claimId, claimUntil: later });
    await update({ discardingAt: now, claimId: null, claimUntil: null });
    await update({ discardingAt: null, claimId: null, claimUntil: null });
    await update({ cleanupAttempts: 1, cleanupNextAt: later });
    await update({ cleanupAttempts: 0, cleanupNextAt: null });

    // Incoherent states rejected in `file_upload`.
    expect(await failure(() => update({ leaseCount: 1, leaseUntil: null }))).toMatch(
      /file_upload_lease_check/,
    );
    expect(await failure(() => update({ leaseCount: 0, leaseUntil: later }))).toMatch(
      /file_upload_lease_check/,
    );
    expect(await failure(() => update({ leaseCount: -1, leaseUntil: later }))).toMatch(
      /file_upload_lease_check/,
    );
    expect(await failure(() => update({ discardingAt: null, claimId, claimUntil: later }))).toMatch(
      /file_upload_claim_check/,
    );
    expect(await failure(() => update({ discardingAt: now, claimId, claimUntil: null }))).toMatch(
      /file_upload_claim_check/,
    );
    expect(
      await failure(() => update({ discardingAt: now, claimId: null, claimUntil: later })),
    ).toMatch(/file_upload_claim_check/);
    expect(await failure(() => update({ cleanupAttempts: 1, cleanupNextAt: null }))).toMatch(
      /file_upload_cleanup_check/,
    );
    expect(await failure(() => update({ cleanupAttempts: 0, cleanupNextAt: later }))).toMatch(
      /file_upload_cleanup_check/,
    );
    expect(await failure(() => update({ cleanupAttempts: -1, cleanupNextAt: later }))).toMatch(
      /file_upload_cleanup_check/,
    );

    // `file_upload_part`: unique key, valid index/size and cascade on deleting the upload.
    const key = `uploads/${w.id}/${u.id}/part-000000-aa11bb22.bin`;
    await db.insert(fileUploadPart).values({
      workspaceId: w.id,
      uploadId: u.id,
      partIndex: 0,
      storageKey: key,
      sizeBytes: 10,
    });
    expect(
      await failure(() =>
        db.insert(fileUploadPart).values({
          workspaceId: w.id,
          uploadId: u.id,
          partIndex: 1,
          storageKey: key,
          sizeBytes: 10,
        }),
      ),
    ).toMatch(/file_upload_part_storage_key_unique/);
    expect(
      await failure(() =>
        db.insert(fileUploadPart).values({
          workspaceId: w.id,
          uploadId: u.id,
          partIndex: -1,
          storageKey: `uploads/${w.id}/${u.id}/part-neg.bin`,
          sizeBytes: 10,
        }),
      ),
    ).toMatch(/file_upload_part_index_check/);
    expect(
      await failure(() =>
        db.insert(fileUploadPart).values({
          workspaceId: w.id,
          uploadId: u.id,
          partIndex: 1,
          storageKey: `uploads/${w.id}/${u.id}/part-zero.bin`,
          sizeBytes: 0,
        }),
      ),
    ).toMatch(/file_upload_part_size_check/);

    // `file_upload_gc`: it survives the deletion of the upload, but goes away in cascade with the
    // workspace.
    await db.insert(fileUploadGc).values({
      workspaceId: w.id,
      uploadId: u.id,
      kind: "object",
      target: `uploads/${w.id}/${u.id}/part-000000-cc33dd44.bin`,
      runAfter: later,
    });
    expect(
      await failure(() =>
        db.insert(fileUploadGc).values({
          workspaceId: w.id,
          uploadId: u.id,
          kind: "object",
          target: `uploads/${w.id}/${u.id}/part-000000-cc33dd44.bin`,
          runAfter: later,
        }),
      ),
    ).toMatch(/file_upload_gc_kind_target_idx/);
    expect(
      await failure(() =>
        db.insert(fileUploadGc).values({
          workspaceId: w.id,
          uploadId: u.id,
          kind: "folder",
          target: `uploads/${w.id}/${u.id}/`,
          runAfter: later,
          claimId,
          claimUntil: null,
        }),
      ),
    ).toMatch(/file_upload_gc_claim_check/);

    await db.delete(fileUpload).where(eq(fileUpload.id, u.id));
    expect(await rowCount("file_upload_part", w.id)).toBe(0);
    expect(await rowCount("file_upload_gc", w.id)).toBe(1);

    await db.delete(workspace).where(eq(workspace.id, w.id));
    expect(await rowCount("file_upload_gc", w.id)).toBe(0);
  });
});
