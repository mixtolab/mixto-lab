import { randomBytes } from "node:crypto";
import {
  createLogger,
  createSecretBox,
  type SecretBox,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  appSetting,
  auditLog,
  connection,
  connectionSecret,
  connectionSecretContext,
  type Database,
  signInProvider,
  signInSecretContext,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { tick } from "../jobs/builtin";
import {
  RESEAL_IDLE_TIMEOUT_MS,
  RESEAL_TURN_SETTING,
  resealConnectionSecrets,
  resealSignInProviders,
} from "./reseal";

// Keys and secrets made up for the test, different on each run.
const key = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;
const OLD = key("k1");
const NEW = key("k2");
const GONE = key("k0");
// Another previous key the installation still has, besides `OLD`.
const ALSO = key("k9");
const box = (current: string, readOnly?: string): SecretBox =>
  createSecretBox({ keyring: secretKeyringFrom(current, readOnly), purpose: "stored-secrets" });

let test: TestDatabase;
let db: Database;
let workspaceId: string;

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.db;
  workspaceId = uuidv7();
  await db.insert(workspace).values({
    id: workspaceId,
    slug: "rotar",
    name: "Rotar",
    timezone: "Etc/UTC",
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
});
afterAll(async () => {
  await test.drop();
});
beforeEach(async () => {
  await db.delete(connection);
  await db.delete(appSetting);
  await db.execute(sql`truncate job, job_run cascade`);
});

/** Saves a connection with a secret per field, sealed with that box. */
async function store(
  sealer: SecretBox,
  secrets: Record<string, string>,
  inWorkspace: string = workspaceId,
): Promise<string> {
  const id = uuidv7();
  await db.insert(connection).values({
    id,
    workspaceId: inWorkspace,
    name: `Fuente ${id}`,
    connectorId: "prueba",
    settingsVersion: 1,
    config: {},
  });
  for (const [field, plain] of Object.entries(secrets)) {
    const value = await sealer.seal(plain, connectionSecretContext(inWorkspace, id, field));
    await db.insert(connectionSecret).values({
      workspaceId: inWorkspace,
      connectionId: id,
      field,
      value,
      keyId: sealer.keyIdOf(value),
    });
  }
  return id;
}

async function rows() {
  return db
    .select()
    .from(connectionSecret)
    .orderBy(asc(connectionSecret.connectionId), asc(connectionSecret.field));
}

describe("volver a sellar al rotar la llave", () => {
  it("pasa todo a la llave nueva, de a lotes, y después se puede retirar la vieja", async () => {
    const first = await store(box(OLD), { password: "clave-uno-1234", apiKey: "llave-uno-5678" });
    const second = await store(box(OLD), { password: "clave-dos-1234" });
    const rotating = box(NEW, OLD);

    expect(await resealConnectionSecrets(db, rotating, { limit: 2 })).toEqual({
      resealed: 2,
      failed: 0,
      remaining: 1,
    });
    expect(await resealConnectionSecrets(db, rotating, { limit: 2 })).toEqual({
      resealed: 1,
      failed: 0,
      remaining: 0,
    });
    // Nothing to do: it does not touch again what already is with today's key.
    const before = await rows();
    expect(await resealConnectionSecrets(db, rotating)).toEqual({
      resealed: 0,
      failed: 0,
      remaining: 0,
    });
    expect(await rows()).toEqual(before);

    const after = box(NEW);
    const opened: Record<string, string> = {};
    for (const row of before) {
      expect(row.keyId).toBe("k2");
      expect(row.value.startsWith("mxs1.k2.")).toBe(true);
      const context = connectionSecretContext(row.workspaceId, row.connectionId, row.field);
      opened[`${row.connectionId}/${row.field}`] = await after.open(row.value, context);
    }
    expect(opened).toEqual({
      [`${first}/apiKey`]: "llave-uno-5678",
      [`${first}/password`]: "clave-uno-1234",
      [`${second}/password`]: "clave-dos-1234",
    });
  });

  it("no toca lo sellado con una llave que ya no está, y lo cuenta", async () => {
    await store(box(GONE), { password: "clave-perdida-1234" });
    await store(box(OLD), { password: "clave-vigente-1234" });
    expect(await resealConnectionSecrets(db, box(NEW, OLD))).toEqual({
      resealed: 1,
      failed: 0,
      remaining: 1,
    });
    expect((await rows()).map((row) => row.keyId).sort()).toEqual(["k0", "k2"]);
  });

  it("un secreto alterado no se rota y se cuenta como fallido", async () => {
    const id = await store(box(OLD), { password: "clave-uno-1234" });
    const other = await box(OLD).seal("otra", connectionSecretContext(workspaceId, id, "otro"));
    // What was sealed for another field, copied here, does not open with this one's context.
    await db
      .update(connectionSecret)
      .set({ value: other })
      .where(eq(connectionSecret.connectionId, id));
    expect(await resealConnectionSecrets(db, box(NEW, OLD))).toEqual({
      resealed: 0,
      failed: 1,
      remaining: 1,
    });
  });

  it("cada llamada al punto de entrada rota un lote y lo anota, sin anotar secretos", async () => {
    await store(box(OLD), { password: "clave-uno-1234" });
    const lines: string[] = [];
    const logger = createLogger({ sink: (line) => lines.push(line) });
    // The key check is created with the old one, as in an installation that was already running.
    await tick(db, { secretBox: box(OLD), logger });
    await tick(db, { secretBox: box(NEW, OLD), logger });
    expect((await rows()).map((row) => row.keyId)).toEqual(["k2"]);
    expect(lines.some((line) => line.includes("secrets.resealed"))).toBe(true);
    expect(lines.join("\n")).not.toContain("clave-uno-1234");
  });

  it("con la llave equivocada no rota nada", async () => {
    await store(box(OLD), { password: "clave-uno-1234" });
    await tick(db, { secretBox: box(OLD) });
    // A key that does not open the check: what is saved is not touched.
    await tick(db, { secretBox: box(key("k3"), key("k1")) });
    expect((await rows()).map((row) => row.keyId)).toEqual(["k1"]);
  });
});

// ── The audit of the re-sealing (ADR 0113) ─────────────────────────────────────────────

/** A workspace of its own per test: the audit is insert-only, it is not emptied between tests. */
async function newWorkspace(): Promise<string> {
  const id = uuidv7();
  await db.insert(workspace).values({
    id,
    slug: `rotar-${id}`,
    name: `Rotar ${id}`,
    timezone: "Etc/UTC",
    locale: "es",
    currency: "XTS",
    weekStart: 1,
  });
  return id;
}

async function resealedRows(inWorkspace: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, inWorkspace), eq(auditLog.action, "secrets.resealed")))
    .orderBy(asc(auditLog.at), asc(auditLog.id));
}

/** Every piece of at least 12 characters of a key, written in ordinary base64, base64url and hex. */
function pieces(keyText: string): string[] {
  const material = Buffer.from(keyText.slice(keyText.indexOf(":") + 1), "base64");
  const forms = [
    material.toString("base64"),
    material.toString("base64url"),
    material.toString("hex"),
  ];
  const out: string[] = [];
  for (const form of forms) {
    for (let at = 0; at + 12 <= form.length; at += 1) out.push(form.slice(at, at + 12));
  }
  return out;
}

describe("la rotación queda en la auditoría", () => {
  it("el detector de trozos ve una llave escrita en cualquiera de sus formas", () => {
    const material = Buffer.from(OLD.slice(3), "base64");
    for (const form of [
      material.toString("base64"),
      material.toString("base64url"),
      material.toString("hex"),
    ]) {
      const text = JSON.stringify({ nota: `llave ${form.slice(5)}` });
      expect(pieces(OLD).some((chunk) => text.includes(chunk))).toBe(true);
    }
    expect(pieces(OLD).some((chunk) => JSON.stringify({ nota: "k1" }).includes(chunk))).toBe(false);
  });

  it("un recifrado deja una fila por espacio, con cuántos, desde qué llave y hacia cuál", async () => {
    const mine = await newWorkspace();
    const other = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234", apiKey: "llave-uno-5678" }, mine);
    await store(box(OLD), { password: "clave-dos-1234" }, other);

    await resealConnectionSecrets(db, box(NEW, OLD), { origin: "tick" });

    const [first, ...extra] = await resealedRows(mine);
    expect(extra).toEqual([]);
    expect(first).toMatchObject({
      workspaceId: mine,
      // The task ran it, not a person.
      actorId: null,
      action: "secrets.resealed",
      entityType: "connection_secret",
      after: {
        origin: "tick",
        resealed: 2,
        failed: 0,
        remaining: 0,
        complete: true,
        fromKeyIds: ["k1"],
        toKeyId: "k2",
      },
    });
    // The database sets the time: the row has its `at`.
    expect(first?.at).toBeInstanceOf(Date);
    const [second] = await resealedRows(other);
    expect(second).toMatchObject({ after: { resealed: 1, remaining: 0, complete: true } });
  });

  it("ninguna fila lleva el valor de una llave, ni un trozo, ni un secreto, ni un sellado", async () => {
    const mine = await newWorkspace();
    await store(box(GONE), { password: "clave-perdida-1234" }, mine);
    await store(box(OLD), { password: "clave-vigente-1234", apiKey: "llave-vigente-5678" }, mine);
    await resealConnectionSecrets(db, box(NEW, OLD));
    const text = JSON.stringify(await resealedRows(mine));
    expect(text).toContain("secrets.resealed");
    for (const chunk of [...pieces(OLD), ...pieces(NEW), ...pieces(GONE)]) {
      expect(text).not.toContain(chunk);
    }
    for (const plain of ["clave-perdida-1234", "clave-vigente-1234", "llave-vigente-5678"]) {
      expect(text).not.toContain(plain);
    }
    for (const row of await rows()) expect(text).not.toContain(row.value);
    expect(text).not.toContain("mxs1.");
  });

  it("un lote que no termina deja la fila diciendo que quedó a medias, y el siguiente que terminó", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234", apiKey: "llave-uno-5678" }, mine);
    await store(box(OLD), { password: "clave-dos-1234" }, mine);
    const rotating = box(NEW, OLD);

    await resealConnectionSecrets(db, rotating, { limit: 2 });
    await resealConnectionSecrets(db, rotating, { limit: 2 });

    const afters = (await resealedRows(mine)).map((row) => row.after);
    expect(afters).toMatchObject([
      { resealed: 2, remaining: 1, complete: false },
      { resealed: 1, remaining: 0, complete: true },
    ]);
  });

  it("una llave que ya no está deja el espacio sin completar aunque el lote avance", async () => {
    const mine = await newWorkspace();
    await store(box(GONE), { password: "clave-perdida-1234" }, mine);
    await store(box(OLD), { password: "clave-vigente-1234" }, mine);
    await resealConnectionSecrets(db, box(NEW, OLD));
    const [row] = await resealedRows(mine);
    expect(row?.after).toMatchObject({ resealed: 1, remaining: 1, complete: false });
  });

  it("cuenta lo que no abrió, y una pasada sin avance no deja fila", async () => {
    const mine = await newWorkspace();
    const id = await store(box(OLD), { password: "clave-uno-1234" }, mine);
    const other = await box(OLD).seal("otra", connectionSecretContext(mine, id, "otro"));
    await db
      .update(connectionSecret)
      .set({ value: other })
      .where(eq(connectionSecret.connectionId, id));
    await resealConnectionSecrets(db, box(NEW, OLD));
    // Nothing was sealed again: there is nothing to assert, and repeating it on each call would fill the
    // log.
    expect(await resealedRows(mine)).toEqual([]);
    await store(box(OLD), { apiKey: "llave-dos-5678" }, mine);
    await resealConnectionSecrets(db, box(NEW, OLD));
    const [row] = await resealedRows(mine);
    expect(row?.after).toMatchObject({ resealed: 1, failed: 1, remaining: 1, complete: false });
  });

  it("sin nada que rotar no deja fila, tampoco con la llave de hoy sola", async () => {
    const mine = await newWorkspace();
    await store(box(NEW), { password: "clave-uno-1234" }, mine);
    await resealConnectionSecrets(db, box(NEW));
    await resealConnectionSecrets(db, box(NEW, OLD));
    expect(await resealedRows(mine)).toEqual([]);
  });

  it("si el lote se corta a la mitad no queda ni un cambio ni una fila", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { a: "clave-a-1234", b: "clave-b-1234", c: "clave-c-1234" }, mine);
    const before = await rows();
    const rotating = box(NEW, OLD);
    // It fails on the second secret with an error that is not the box's: the batch is cut.
    let calls = 0;
    const cut: SecretBox = {
      ...rotating,
      reseal: async (sealed, context) => {
        calls += 1;
        if (calls === 2) throw new Error("se cortó");
        return rotating.reseal(sealed, context);
      },
    };
    await expect(resealConnectionSecrets(db, cut)).rejects.toThrow("se cortó");
    expect(await rows()).toEqual(before);
    expect(await resealedRows(mine)).toEqual([]);
    // The next pass finishes it and then the row does remain.
    expect(await resealConnectionSecrets(db, rotating)).toMatchObject({ resealed: 3 });
    expect(await resealedRows(mine)).toHaveLength(1);
  });

  it("si la fila no se puede escribir, el lote tampoco queda", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234" }, mine);
    const before = await rows();
    await db.execute(sql`create function reseal_test_refuse() returns trigger language plpgsql as
      $$ begin raise exception 'auditoría rechazada'; end $$`);
    await db.execute(sql`create trigger reseal_test_refuse before insert on audit_log
      for each row execute function reseal_test_refuse()`);
    try {
      await expect(resealConnectionSecrets(db, box(NEW, OLD))).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger reseal_test_refuse on audit_log`);
      await db.execute(sql`drop function reseal_test_refuse()`);
    }
    expect(await rows()).toEqual(before);
    expect(await resealedRows(mine)).toEqual([]);
  });

  it("dos instancias a la vez no repiten ni pierden un secreto, y la auditoría suma lo mismo", async () => {
    const mine = await newWorkspace();
    for (let i = 0; i < 6; i += 1) await store(box(OLD), { password: `clave-${i}-1234` }, mine);
    const rotating = box(NEW, OLD);
    const results = await Promise.all([
      resealConnectionSecrets(db, rotating, { limit: 4 }),
      resealConnectionSecrets(db, rotating, { limit: 4 }),
    ]);
    // What one did not do for not having the turn, the next call does.
    while ((await resealConnectionSecrets(db, rotating, { limit: 4 })).remaining > 0) {
      /* goes on */
    }
    const audited = (await resealedRows(mine)).reduce(
      (sum, row) => sum + Number((row.after as { resealed: number }).resealed),
      0,
    );
    expect(audited).toBe(6);
    expect(results.reduce((sum, result) => sum + result.resealed, 0)).toBeLessThanOrEqual(6);
    expect(
      (await rows()).filter((row) => row.workspaceId === mine).map((row) => row.keyId),
    ).toEqual(Array(6).fill("k2"));
    // The last row is the one that says it finished.
    const last = (await resealedRows(mine)).at(-1);
    expect(last?.after).toMatchObject({ complete: true });
  });

  it("si otra instancia tiene el turno no espera ni cambia nada", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234" }, mine);
    const rotating = box(NEW, OLD);
    // A first pass so that the turn row exists.
    await resealConnectionSecrets(db, rotating);
    await store(box(OLD), { apiKey: "llave-dos-5678" }, mine);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => {};
    const taken = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx
        .select()
        .from(appSetting)
        .where(eq(appSetting.key, RESEAL_TURN_SETTING))
        .for("update");
      locked();
      await held;
    });
    await taken;
    try {
      const result = await resealConnectionSecrets(db, rotating);
      expect(result).toEqual({ resealed: 0, failed: 0, remaining: 1, busy: true });
    } finally {
      release();
      await holder;
    }
    expect(await resealConnectionSecrets(db, rotating)).toEqual({
      resealed: 1,
      failed: 0,
      remaining: 0,
    });
  });

  it("la hora del último lote queda en el turno y es la de sus filas", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234" }, mine);
    await resealConnectionSecrets(db, box(NEW, OLD));
    const [turn] = await db
      .select()
      .from(appSetting)
      .where(eq(appSetting.key, RESEAL_TURN_SETTING));
    const [row] = await resealedRows(mine);
    const stored = ((turn?.value ?? {}) as { lastBatchAt?: string }).lastBatchAt;
    expect(row).toBeDefined();
    expect(new Date(stored ?? "").getTime()).toBe(row ? row.at.getTime() : Number.NaN);
  });

  it("un lote que empezó antes que el último confirmado no escribe: la fila más reciente es la más nueva", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234" }, mine);
    await resealConnectionSecrets(db, box(NEW, OLD));
    await store(box(OLD), { apiKey: "llave-dos-5678" }, mine);
    // Another instance committed a batch whose database time is later than this one's start:
    // without deadlines, the time is set in the future.
    await db
      .update(appSetting)
      .set({ value: { lastBatchAt: "2999-01-01T00:00:00.000000+00:00" } })
      .where(eq(appSetting.key, RESEAL_TURN_SETTING));
    const before = await rows();
    expect(await resealConnectionSecrets(db, box(NEW, OLD))).toEqual({
      resealed: 0,
      failed: 0,
      remaining: 1,
      busy: true,
    });
    expect(await rows()).toEqual(before);
    expect(await resealedRows(mine)).toHaveLength(1);
  });

  it("la llamada al punto de entrada de tareas anota que la corrió la tarea", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234" }, mine);
    await tick(db, { secretBox: box(OLD) });
    await tick(db, { secretBox: box(NEW, OLD) });
    const [row] = await resealedRows(mine);
    expect(row?.after).toMatchObject({ origin: "tick", resealed: 1, complete: true });
  });
});

// ── What the review found (ADR 0113, "Changes from the review") ─────────────────────

/** Another instance with the turn taken, until released. */
async function holdTurn(): Promise<() => Promise<void>> {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => {};
  const taken = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = db.transaction(async (tx) => {
    await tx.select().from(appSetting).where(eq(appSetting.key, RESEAL_TURN_SETTING)).for("update");
    locked();
    await held;
  });
  await taken;
  return async () => {
    release();
    await holder;
  };
}

describe("el turno, las filas por espacio y el lote detenido", () => {
  it("el turno es solo su fila: otra fila de app_setting con una hora de lote no lo da", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234" }, mine);
    const rotating = box(NEW, OLD);
    // A first pass so that the turn row exists.
    await resealConnectionSecrets(db, rotating);
    await store(box(OLD), { apiKey: "llave-dos-5678" }, mine);
    // Some other `app_setting` row that also keeps a time, already past.
    await db
      .insert(appSetting)
      .values({ key: "otra.tarea", value: { lastBatchAt: "2000-01-01T00:00:00.000000+00:00" } });
    const before = await rows();
    const busy = { resealed: 0, failed: 0, remaining: 1, busy: true };

    // With a batch committed after this one's start, that row does not serve as a turn.
    await db
      .update(appSetting)
      .set({ value: { lastBatchAt: "2999-01-01T00:00:00.000000+00:00" } })
      .where(eq(appSetting.key, RESEAL_TURN_SETTING));
    expect(await resealConnectionSecrets(db, rotating)).toEqual(busy);
    // And with the turn taken by another instance, neither.
    await db.update(appSetting).set({ value: {} }).where(eq(appSetting.key, RESEAL_TURN_SETTING));
    const release = await holdTurn();
    // Whatever happens with the test, the turn is released at the end.
    onTestFinished(() => release());
    expect(await resealConnectionSecrets(db, rotating)).toEqual(busy);
    await release();
    expect(await rows()).toEqual(before);
    expect(await resealedRows(mine)).toHaveLength(1);
    // The other row stays as it was: the batch does not touch it.
    const [other] = await db.select().from(appSetting).where(eq(appSetting.key, "otra.tarea"));
    expect(other?.value).toEqual({ lastBatchAt: "2000-01-01T00:00:00.000000+00:00" });
  });

  it("la fila de un espacio solo cuenta lo suyo, y un espacio al que el lote no llegó no tiene fila aunque le falte", async () => {
    const first = await newWorkspace();
    const second = await newWorkspace();
    // The batch order is that of the connections: first those of the first workspace.
    await store(box(OLD), { password: "clave-uno-1234", apiKey: "llave-uno-5678" }, first);
    const broken = await store(box(OLD), { password: "clave-rota-1234" }, first);
    const other = await box(OLD).seal("otra", connectionSecretContext(first, broken, "otro"));
    await db
      .update(connectionSecret)
      .set({ value: other })
      .where(eq(connectionSecret.connectionId, broken));
    await store(box(ALSO), { password: "clave-dos-1234", apiKey: "llave-dos-5678" }, second);
    await store(box(GONE), { password: "clave-perdida-1234" }, second);
    const rotating = box(NEW, `${OLD},${ALSO}`);
    const keysOf = async (inWorkspace: string) =>
      (await rows())
        .filter((row) => row.workspaceId === inWorkspace)
        .map((row) => row.keyId)
        .sort();

    // The first batch is only enough for the first workspace.
    expect(await resealConnectionSecrets(db, rotating, { limit: 3 })).toEqual({
      resealed: 2,
      failed: 1,
      remaining: 4,
    });
    // Its row speaks only of it: it has one left, not the installation's four.
    expect((await resealedRows(first)).map((row) => row.after)).toEqual([
      {
        origin: "direct",
        resealed: 2,
        failed: 1,
        remaining: 1,
        complete: false,
        fromKeyIds: ["k1"],
        toKeyId: "k2",
      },
    ]);
    // The second workspace has no row and is still whole with the previous keys: "no row" does not
    // mean there was nothing to rotate.
    expect(await resealedRows(second)).toEqual([]);
    expect(await keysOf(second)).toEqual(["k0", "k9", "k9"]);

    // The next batch reaches the second. What fails belongs to the first and does not appear in its
    // row.
    expect(await resealConnectionSecrets(db, rotating)).toEqual({
      resealed: 2,
      failed: 1,
      remaining: 2,
    });
    expect((await resealedRows(second)).map((row) => row.after)).toEqual([
      {
        origin: "direct",
        resealed: 2,
        failed: 0,
        remaining: 1,
        complete: false,
        fromKeyIds: ["k9"],
        toKeyId: "k2",
      },
    ]);
    // Nothing was changed for the first this time: it keeps its single row.
    expect(await resealedRows(first)).toHaveLength(1);
    expect(await keysOf(second)).toEqual(["k0", "k2", "k2"]);
  });

  it("la transacción del lote lleva su plazo de sesión ociosa, y no lo deja puesto en la conexión", async () => {
    const mine = await newWorkspace();
    await store(box(OLD), { password: "clave-uno-1234" }, mine);
    // The database itself notes what deadline the session changing the secret has.
    await db.execute(sql`create table reseal_test_seen (n serial primary key, idle text not null)`);
    await db.execute(sql`create function reseal_test_note() returns trigger language plpgsql as
      $$ begin
        insert into reseal_test_seen (idle)
          values (current_setting('idle_in_transaction_session_timeout'));
        return new;
      end $$`);
    await db.execute(sql`create trigger reseal_test_note before update on connection_secret
      for each row execute function reseal_test_note()`);
    let seen: string[];
    try {
      await resealConnectionSecrets(db, box(NEW, OLD));
      await store(box(OLD), { apiKey: "llave-dos-5678" }, mine);
      await resealConnectionSecrets(db, box(NEW, OLD), { idleTimeoutMs: 1500 });
      const noted = await db.execute<{ idle: string }>(
        sql`select idle from reseal_test_seen order by n`,
      );
      seen = noted.rows.map((row) => row.idle);
    } finally {
      await db.execute(sql`drop trigger reseal_test_note on connection_secret`);
      await db.execute(sql`drop function reseal_test_note()`);
      await db.execute(sql`drop table reseal_test_seen`);
    }
    expect(RESEAL_IDLE_TIMEOUT_MS).toBe(30_000);
    expect(seen).toEqual(["30s", "1500ms"]);
    // Outside the batch no pool connection keeps the deadline: it belongs only to that transaction.
    // All have their session's one, which the pool sets on opening them (one minute, ADR 0134).
    const after = await Promise.all(
      Array.from({ length: 8 }, () =>
        db.execute<{ idle: string }>(
          sql`select current_setting('idle_in_transaction_session_timeout') as idle`,
        ),
      ),
    );
    expect(after.map((result) => result.rows[0]?.idle)).toEqual(Array(8).fill("1min"));
  });

  it("un lote que se queda detenido a la mitad lo corta la base: suelta el turno y los secretos, y no deja nada", async () => {
    const mine = await newWorkspace();
    const id = await store(
      box(OLD),
      { a: "clave-a-1234", b: "clave-b-1234", c: "clave-c-1234" },
      mine,
    );
    const before = await rows();
    const rotating = box(NEW, OLD);
    let resume: () => void = () => {};
    const stopped = new Promise<void>((resolve) => {
      resume = resolve;
    });
    // Whatever happens with the test, the stopped instance goes on at the end and releases its own.
    onTestFinished(() => resume());
    let reached: () => void = () => {};
    const inside = new Promise<void>((resolve) => {
      reached = resolve;
    });
    // The instance stops with the first secret already changed, without dying.
    let calls = 0;
    const stalled: SecretBox = {
      ...rotating,
      reseal: async (sealed, context) => {
        calls += 1;
        if (calls === 2) {
          reached();
          await stopped;
        }
        return rotating.reseal(sealed, context);
      },
    };
    const outcome = resealConnectionSecrets(db, stalled, { idleTimeoutMs: 200 }).then(
      () => "terminó",
      () => "cortado",
    );
    // It got to stop, or the database cut it first (a very slow machine): it counts the same.
    await Promise.race([inside, outcome]);
    // Whoever wants to save that secret waits for it to be released. It carries no deadline of its
    // own: what unsticks it is the database cutting the stopped instance, however long it takes.
    await db.transaction(async (tx) => {
      await tx
        .select({ field: connectionSecret.field })
        .from(connectionSecret)
        .where(eq(connectionSecret.connectionId, id))
        .for("update");
    });
    resume();
    expect(await outcome).toBe("cortado");
    // Not a change nor a row, and the turn was left free: the next call does the whole batch.
    expect(await rows()).toEqual(before);
    expect(await resealedRows(mine)).toEqual([]);
    expect(await resealConnectionSecrets(db, rotating)).toEqual({
      resealed: 3,
      failed: 0,
      remaining: 0,
    });
    expect(await resealedRows(mine)).toHaveLength(1);
  });
});

describe("the secrets of what people sign in with (ADR 0383)", () => {
  const secretOf = async () => (await db.select().from(signInProvider))[0]?.secretSealed ?? "";
  const google = (secretSealed: string) =>
    db
      .insert(signInProvider)
      .values({ kind: "google", enabled: true, clientId: "mixto", secretSealed });
  const context = signInSecretContext("google");

  beforeEach(async () => {
    await db.delete(signInProvider);
  });

  it("are sealed again with the key of today on the tasks' call, and the old one can go", async () => {
    await google(await box(OLD).seal("secreto-de-google", context));
    const logs: string[] = [];
    const logger = createLogger({ level: "debug", sink: (line) => logs.push(line) });
    const rotating = box(NEW, OLD);
    await tick(db, { secretBox: rotating, logger });
    expect(await box(NEW).open(await secretOf(), context)).toBe("secreto-de-google");
    expect(logs.join("\n")).toContain('"secrets.sign_in_resealed"');
    expect(logs.join("\n")).not.toContain("secreto-de-google");
    // What is already with the key of today is left as it is.
    const before = await secretOf();
    expect(await resealSignInProviders(db, rotating)).toEqual({ resealed: 0, failed: 0 });
    expect(await secretOf()).toBe(before);
  });

  it("one that no key opens is counted and not touched, and a row without a secret is skipped", async () => {
    const lost = await box(GONE).seal("x", context);
    await google(lost);
    expect(await resealSignInProviders(db, box(NEW, OLD))).toEqual({ resealed: 0, failed: 1 });
    expect(await secretOf()).toBe(lost);
    await db.update(signInProvider).set({ clientId: null, secretSealed: null });
    expect(await resealSignInProviders(db, box(NEW, OLD))).toEqual({ resealed: 0, failed: 0 });
  });
});
