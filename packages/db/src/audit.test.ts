import { uuidv7 } from "@mixto/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AUDIT_PAGE_SIZE,
  type AuditCursor,
  encodeAuditCursor,
  isAuditCursor,
  listAudit,
  listAuditActors,
  parseAuditCursor,
  recordAudit,
} from "./audit";
import type { Database } from "./client";
import { auditLog, user, workspace } from "./schema";
import { createTestDatabase, type TestDatabase } from "./test-database";

let t: TestDatabase;
let db: Database;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t.drop();
});

async function newWorkspace(): Promise<string> {
  const id = uuidv7();
  await db.insert(workspace).values({
    id,
    slug: `w-${id}`,
    name: "Espacio de prueba",
    timezone: "Etc/UTC",
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
  return id;
}

async function newUser(name: string): Promise<string> {
  const id = uuidv7();
  await db.insert(user).values({ id, email: `${id}@ejemplo.test`, name });
  return id;
}

describe("escribir una fila", () => {
  it("guarda autor, acción, antes y después", async () => {
    const workspaceId = await newWorkspace();
    const actorId = await newUser("Ana");
    await recordAudit(db, {
      workspaceId,
      actorId,
      action: "member.role_changed",
      entityType: "member",
      entityId: "abc",
      before: { role: "viewer" },
      after: { role: "editor" },
    });
    const [row] = await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    expect(row).toMatchObject({
      actorId,
      action: "member.role_changed",
      entityType: "member",
      entityId: "abc",
      before: { role: "viewer" },
      after: { role: "editor" },
      ip: null,
    });
  });

  it("no deja pasar secretos, a ninguna profundidad", async () => {
    const workspaceId = await newWorkspace();
    await recordAudit(db, {
      workspaceId,
      actorId: null,
      action: "workspace.updated",
      entityType: "workspace",
      before: null,
      after: { nested: { password: "no-debe-verse", apiKey: "tampoco" }, ok: "visible" },
    });
    const [row] = await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId));
    const text = JSON.stringify(row?.after);
    expect(text).not.toContain("no-debe-verse");
    expect(text).not.toContain("tampoco");
    expect(text).toContain("visible");
  });

  it("si la transacción se deshace, la fila también", async () => {
    const workspaceId = await newWorkspace();
    await expect(
      db.transaction(async (tx) => {
        await recordAudit(tx, {
          workspaceId,
          actorId: null,
          action: "workspace.updated",
          entityType: "workspace",
        });
        throw new Error("falla después de escribir");
      }),
    ).rejects.toThrow();
    expect(await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId))).toEqual(
      [],
    );
  });

  it("no se puede editar ni borrar una fila", async () => {
    const workspaceId = await newWorkspace();
    await recordAudit(db, {
      workspaceId,
      actorId: null,
      action: "workspace.updated",
      entityType: "workspace",
    });
    await expect(
      db.update(auditLog).set({ action: "otra" }).where(eq(auditLog.workspaceId, workspaceId)),
    ).rejects.toThrow();
    await expect(
      db.delete(auditLog).where(eq(auditLog.workspaceId, workspaceId)),
    ).rejects.toThrow();
  });
});

describe("consultar", () => {
  it("pagina de la más nueva a la más vieja sin repetir ni perder filas", async () => {
    const workspaceId = await newWorkspace();
    const total = AUDIT_PAGE_SIZE + 7;
    for (let i = 0; i < total; i += 1) {
      await recordAudit(db, {
        workspaceId,
        actorId: null,
        action: "workspace.updated",
        entityType: "workspace",
        after: { n: i },
      });
    }
    const first = await listAudit(db, { workspaceId });
    expect(first.rows).toHaveLength(AUDIT_PAGE_SIZE);
    expect(first.next).not.toBeNull();
    const second = await listAudit(db, { workspaceId }, first.next ? { after: first.next } : {});
    expect(second.rows).toHaveLength(7);
    expect(second.next).toBeNull();
    const seen = [...first.rows, ...second.rows].map((r) => (r.after as { n: number }).n);
    expect(seen).toEqual(Array.from({ length: total }, (_, i) => total - 1 - i));
  });

  it("filtra por acción y por autor, y solo ve su espacio", async () => {
    const a = await newWorkspace();
    const b = await newWorkspace();
    const ana = await newUser("Ana");
    const beto = await newUser("Beto");
    await recordAudit(db, {
      workspaceId: a,
      actorId: ana,
      action: "member.removed",
      entityType: "member",
    });
    await recordAudit(db, {
      workspaceId: a,
      actorId: beto,
      action: "invitation.created",
      entityType: "invitation",
    });
    await recordAudit(db, {
      workspaceId: b,
      actorId: ana,
      action: "member.removed",
      entityType: "member",
    });

    expect((await listAudit(db, { workspaceId: a })).rows).toHaveLength(2);
    const byAction = await listAudit(db, { workspaceId: a, action: "member.removed" });
    expect(byAction.rows.map((r) => r.actorName)).toEqual(["Ana"]);
    const byActor = await listAudit(db, { workspaceId: a, actorId: beto });
    expect(byActor.rows.map((r) => r.action)).toEqual(["invitation.created"]);
    expect((await listAuditActors(db, a)).map((x) => x.name)).toEqual(["Ana", "Beto"]);
  });

  it("al borrar a la persona, sus filas siguen con el autor vacío", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newUser("Ana");
    await recordAudit(db, {
      workspaceId,
      actorId: ana,
      action: "member.removed",
      entityType: "member",
    });
    await db.delete(user).where(eq(user.id, ana));
    const { rows } = await listAudit(db, { workspaceId });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: null, actorName: null });
  });
});

/**
 * A test UUID with the number `n` at the end, to fix the order of the `id`s. The identifier is
 * unique in the whole table, so each test uses its own (`salt` goes up before each one).
 */
let salt = 0;
beforeEach(() => {
  salt += 1;
});
const fakeId = (n: number) =>
  `00000000-0000-7${String(salt).padStart(3, "0")}-8000-${String(n).padStart(12, "0")}`;

/**
 * Inserts a row with its exact `id` and `at` (with microseconds), without going through `recordAudit`.
 */
async function insertAt(workspaceId: string, id: string, at: string): Promise<void> {
  await db.execute(sql`
    insert into audit_log (id, workspace_id, action, entity_type, at)
    values (${id}, ${workspaceId}, 'workspace.updated', 'workspace', ${at}::timestamptz)`);
}

/** Walks the whole list `limit` at a time and returns the `id`s in the order they came out. */
async function walk(workspaceId: string, limit: number): Promise<string[]> {
  const seen: string[] = [];
  let after: AuditCursor | undefined;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = await listAudit(db, { workspaceId }, after ? { limit, after } : { limit });
    seen.push(...page.rows.map((r) => r.id));
    if (!page.next) return seen;
    after = page.next;
  }
  throw new Error("La paginación no termina");
}

describe("el orden es la hora de la base, y a igual hora el id", () => {
  it("lista por `at` aunque el `id` vaya al revés", async () => {
    const workspaceId = await newWorkspace();
    // The oldest row has the highest id: a process with a fast clock wrote it earlier.
    await insertAt(workspaceId, fakeId(9), "2026-03-01 10:00:00+00");
    await insertAt(workspaceId, fakeId(1), "2026-03-01 10:00:05+00");
    const { rows } = await listAudit(db, { workspaceId });
    expect(rows.map((r) => r.id)).toEqual([fakeId(1), fakeId(9)]);
    // With another hand of `at` the result is reversed: `at` rules, not the `id`.
    const other = await newWorkspace();
    await insertAt(other, fakeId(11), "2026-03-01 10:00:00+00");
    await insertAt(other, fakeId(19), "2026-03-01 10:00:05+00");
    expect((await listAudit(db, { workspaceId: other })).rows.map((r) => r.id)).toEqual([
      fakeId(19),
      fakeId(11),
    ]);
  });

  it("a igual hora, desempata por id, de mayor a menor", async () => {
    const workspaceId = await newWorkspace();
    for (const n of [4, 7, 2, 9]) await insertAt(workspaceId, fakeId(n), "2026-03-01 10:00:00+00");
    const { rows } = await listAudit(db, { workspaceId });
    expect(rows.map((r) => r.id)).toEqual([fakeId(9), fakeId(7), fakeId(4), fakeId(2)]);
  });

  it("`at` la pone la base: es el inicio de la transacción, no el reloj del proceso", async () => {
    const workspaceId = await newWorkspace();
    const startedAt = await db.transaction(async (tx) => {
      const [{ now } = { now: "" }] = (await tx.execute(sql`select now()::text as now`)).rows as {
        now: string;
      }[];
      // Waits a little: a time set on each insert (clock_timestamp) or by the process would come
      // out after the start of the transaction.
      await tx.execute(sql`select pg_sleep(0.05)`);
      for (const n of [1, 2, 3]) {
        await recordAudit(tx, {
          workspaceId,
          actorId: null,
          action: "workspace.updated",
          entityType: "workspace",
          after: { n },
        });
      }
      return now;
    });
    const same = await db.execute(sql`
      select count(distinct at)::int as distintas,
             bool_and(at = ${startedAt}::timestamptz) as todas_al_inicio
      from audit_log where workspace_id = ${workspaceId}`);
    expect(same.rows[0]).toEqual({ distintas: 1, todas_al_inicio: true });
    // The three have the same time; the tie break by id leaves the last written first.
    const { rows } = await listAudit(db, { workspaceId });
    expect(rows.map((r) => (r.after as { n: number }).n)).toEqual([3, 2, 1]);
  });

  it("recorre todo sin repetir ni perder filas con varias a la misma hora y a los microsegundos", async () => {
    const workspaceId = await newWorkspace();
    // [id, time]. Three rows at .123456 (tie), one at .123400 (same millisecond, a bit earlier),
    // two at .123000 (tie), one at .124000 and one of another day. A cursor rounded to milliseconds
    // would skip the .123400 one on continuing after those of .123456.
    const rows: [number, string][] = [
      [5, "2026-03-01 10:00:00.123000+00"],
      [1, "2026-03-01 10:00:00.123456+00"],
      [9, "2026-03-01 10:00:00.123456+00"],
      [4, "2026-03-01 10:00:00.123456+00"],
      [8, "2026-03-01 10:00:00.123400+00"],
      [2, "2026-03-01 10:00:00.123000+00"],
      [3, "2026-03-01 10:00:00.124000+00"],
      [7, "2026-02-28 10:00:00.999999+00"],
    ];
    for (const [n, at] of rows) await insertAt(workspaceId, fakeId(n), at);
    const expected = [3, 9, 4, 1, 8, 5, 2, 7].map(fakeId);
    for (const limit of [1, 2, 3, 4, 100]) {
      expect(await walk(workspaceId, limit)).toEqual(expected);
    }
    // The cursor carries the time with its six decimals.
    const first = await listAudit(db, { workspaceId }, { limit: 4 });
    expect(first.next).toEqual({ at: "2026-03-01T10:00:00.123456Z", id: fakeId(1) });
  });

  it("recorre todo con los filtros de espacio, acción y rango de horas", async () => {
    const workspaceId = await newWorkspace();
    const other = await newWorkspace();
    for (let n = 1; n <= 9; n += 1) {
      await insertAt(workspaceId, fakeId(n), `2026-03-01 10:00:0${n % 3}.${n}00000+00`);
    }
    await insertAt(other, fakeId(99), "2026-03-01 10:00:01+00");
    const from = new Date("2026-03-01T10:00:01.000Z");
    const to = new Date("2026-03-01T10:00:02.000Z");
    const seen: string[] = [];
    let after: AuditCursor | undefined;
    do {
      const page = await listAudit(
        db,
        { workspaceId, from, to },
        after ? { limit: 2, after } : { limit: 2 },
      );
      seen.push(...page.rows.map((r) => r.id));
      after = page.next ?? undefined;
    } while (after);
    const all = (await listAudit(db, { workspaceId, from, to }, { limit: 200 })).rows.map(
      (r) => r.id,
    );
    expect(all).toHaveLength(3);
    expect(seen).toEqual(all);
    expect(seen).not.toContain(fakeId(99));
  });

  it("el índice sirve al orden y al rango: lee en orden, sin ordenar aparte", async () => {
    const workspaceId = await newWorkspace();
    for (let n = 1; n <= 5; n += 1)
      await insertAt(workspaceId, fakeId(n), "2026-03-01 10:00:00+00");
    const plan = await db.transaction(async (tx) => {
      // With small tables the planner prefers to read everything; that option is taken away to see
      // which index it would use.
      await tx.execute(sql`set local enable_seqscan = off`);
      await tx.execute(sql`set local enable_bitmapscan = off`);
      const result = await tx.execute(sql`
        explain select id from audit_log
        where workspace_id = ${workspaceId}
          and at >= '2026-03-01 00:00+00'::timestamptz and at < '2026-03-02 00:00+00'::timestamptz
          and (at, id) < ('2026-03-01 10:00:00+00'::timestamptz, ${fakeId(3)}::uuid)
        order by at desc, id desc limit 10`);
      return (result.rows as { "QUERY PLAN": string }[]).map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("audit_log_workspace_at_id_idx");
    expect(plan).not.toMatch(/\bSort\b/);
  });
});

describe("el cursor", () => {
  const cursor: AuditCursor = { at: "2026-03-01T10:00:00.123456Z", id: fakeId(5) };

  it("se escribe y se lee igual", () => {
    expect(parseAuditCursor(encodeAuditCursor(cursor))).toEqual(cursor);
  });

  it("rechaza uno de antes (solo el id), uno cortado y uno inventado", () => {
    for (const text of [
      fakeId(5),
      uuidv7(),
      "",
      "_",
      `2026-03-01T10:00:00Z_${fakeId(5)}`,
      `2026-03-01T10:00:00.123Z_${fakeId(5)}`,
      `2026-02-30T10:00:00.123456Z_${fakeId(5)}`,
      `2026-03-01T25:00:00.123456Z_${fakeId(5)}`,
      `2026-03-01T10:00:00.123456Z_no-es-uuid`,
      `2026-03-01T10:00:00.123456Z_${fakeId(5)}; drop table audit_log`,
      `2026-03-01T10:00:00.123456+02:00_${fakeId(5)}`,
    ]) {
      expect(parseAuditCursor(text), text).toBeNull();
    }
    expect(isAuditCursor({ id: fakeId(5) })).toBe(false);
    expect(isAuditCursor(null)).toBe(false);
  });

  it("listAudit no acepta un cursor mal formado", async () => {
    const workspaceId = await newWorkspace();
    await expect(
      listAudit(db, { workspaceId }, { after: { id: fakeId(5) } as unknown as AuditCursor }),
    ).rejects.toThrow(TypeError);
  });
});
