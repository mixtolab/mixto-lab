/**
 * El límite de las pruebas de conexión (ADR 0125) y de los cambios de destino o secreto
 * (ADR 0244). Cada regla se prueba contando llamadas a
 * una fuente de mentira, no tiempo: pasado el tope, la fuente no recibe ni una llamada más.
 * Las fuentes, claves y personas son inventadas.
 */
import { randomBytes } from "node:crypto";
import {
  type AnyConnector,
  createConnectorRegistry,
  defineConnector,
  sourceErrorClass,
  testReport,
} from "@mixto/connectors";
import {
  createTestContext,
  LEAKY_FIELDS,
  LEAKY_MANIFEST,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { auditLog, authThrottle, connection, connectionSecret, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ConnectionTestLimits } from "./auth/policy";
import { createSecurityLog } from "./auth/security-log";
import { refreshCatalog } from "./catalog";
import { type ConnectionTestGuard, createConnectionTestGuard } from "./connection-test-limit";
import {
  type ConnectionTestDeps,
  createConnection,
  testConnection,
  testConnectionDraft,
  updateConnection,
} from "./connections";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Topes chicos para poder agotarlos, con lo compartido por encima de lo personal. */
const LIMITS: ConnectionTestLimits = {
  perPerson: 6,
  perPersonAndConnection: 3,
  perConnection: 5,
  draftPerPerson: 4,
  draftPerWorkspace: 7,
};

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});
const config = { host: "fuente.ejemplo.test", user: "lectora", password: "clave-de-mentira-uno" };

let t: TestDatabase;
let db: Database;
let deps: ConnectionTestDeps;
/** Cuántas veces llegó una prueba a la fuente de mentira. */
let sourceCalls = 0;
/** Que la fuente de mentira falle: una prueba que falla también gasta cupo. */
let sourceFails = false;
let clock = new Date("2031-05-06T10:00:00Z");
let securityLines: Record<string, unknown>[] = [];
/** Cada destino y clave con los que se abrió la fuente de mentira. */
let opened: string[] = [];

/** Para armar el escenario de una prueba sin gastar el cupo que se va a medir. */
const free: ConnectionTestGuard = {
  async admitSaved() {},
  async admitDraft() {},
  async admitCreate() {},
  async admitChange() {},
};

/** Una fuente con catálogo: leerlo la abre, sin pasar por "Probar conexión". */
const catalogConnector = (): AnyConnector =>
  defineConnector({
    manifest: {
      ...LEAKY_MANIFEST,
      id: "catalogada",
      capabilities: ["catalog"],
      config: { fields: LEAKY_FIELDS },
    },
    async test() {
      return testReport([]);
    },
    async open(values) {
      opened.push(`${values.host}|${values.password}`);
      return {
        async execute() {
          throw new Error("this pretend connector runs no queries");
        },
        async introspect() {
          return { resources: [], truncated: false };
        },
        async close() {},
      };
    },
    upgrades: {},
  });

const countingConnector = (): AnyConnector =>
  defineConnector({
    manifest: {
      ...LEAKY_MANIFEST,
      id: "contadora",
      capabilities: [],
      config: { fields: LEAKY_FIELDS },
    },
    async test() {
      sourceCalls += 1;
      if (sourceFails) throw new Error("fuente caída de mentira");
      return testReport([]);
    },
    async open() {
      return {
        async execute() {
          throw new Error("this pretend connector runs no queries");
        },
        async close() {},
      };
    },
    upgrades: {},
  });

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  sourceCalls = 0;
  sourceFails = false;
  securityLines = [];
  clock = new Date("2031-05-06T10:00:00Z");
  const registry = createConnectorRegistry();
  registry.register(countingConnector());
  registry.register(catalogConnector());
  opened = [];
  const logger = createLogger({
    level: "debug",
    sink: (line) => securityLines.push(JSON.parse(line) as Record<string, unknown>),
  });
  deps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger,
    testGuard: createConnectionTestGuard({
      db,
      logger,
      limits: LIMITS,
      securityLog: createSecurityLog({ logger, timers: false }),
      now: () => clock,
    }),
  };
});

async function newWorkspace(): Promise<string> {
  return insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
}

async function newAdmin(workspaceId: string, name: string, role = OWNER_ROLE): Promise<Actor> {
  const person = await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`, name);
  return addMember(db, workspaceId, person.id, role);
}

/** La misma persona como miembro de otro espacio. */
async function alsoIn(workspaceId: string, actor: Actor): Promise<Actor> {
  return addMember(db, workspaceId, actor.userId, OWNER_ROLE);
}

async function newConnection(workspaceId: string, owner: Actor, name = "Fuente de pruebas") {
  const created = await createConnection({ ...deps, testGuard: free }, owner, {
    workspaceId,
    name,
    connectorId: "contadora",
    config,
  });
  return { workspaceId, connectionId: created.id };
}

const draft = (workspaceId: string) => ({ workspaceId, connectorId: "contadora", config });

const isRateLimited = (error: unknown): boolean =>
  isAppError(error) && error.code === "rate_limited" && error.status === 429;

async function testedRows(workspaceId: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "connection.tested")));
}

describe("probar una conexión guardada", () => {
  it("una persona prueba una misma conexión hasta su tope; la siguiente no llega a la fuente", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < LIMITS.perPersonAndConnection; i += 1) {
      expect((await testConnection(deps, ana, target)).ok).toBe(true);
    }
    expect(sourceCalls).toBe(3);

    const [before] = await db
      .select()
      .from(connection)
      .where(eq(connection.id, target.connectionId));
    const rows = (await testedRows(workspaceId)).length;
    const failure = await testConnection(deps, ana, target).catch((e: unknown) => e);

    expect(isRateLimited(failure)).toBe(true);
    // Ni una llamada más a la fuente, ni una fila de auditoría, ni cambio en la última prueba.
    expect(sourceCalls).toBe(3);
    expect(await testedRows(workspaceId)).toHaveLength(rows);
    const [after] = await db
      .select()
      .from(connection)
      .where(eq(connection.id, target.connectionId));
    expect(after?.lastTestedAt).toEqual(before?.lastTestedAt);
    expect(after?.lastTestOk).toBe(before?.lastTestOk);
  });

  it("la respuesta dice cuándo vuelve a caber y no dice qué llave se agotó", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < 3; i += 1) await testConnection(deps, ana, target);
    clock = new Date(clock.getTime() + 10 * MINUTE);
    const failure = await testConnection(deps, ana, target).catch((e: unknown) => e);
    if (!isAppError(failure)) throw new Error("tenía que fallar con un error de la app");
    expect(failure.details).toEqual({
      reason: "connection_test_limit",
      retryAfterSeconds: 50 * 60,
    });
  });

  it("probar mal también gasta cupo, y un acierto no reinicia la cuenta", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    sourceFails = true;
    await expect(testConnection(deps, ana, target)).rejects.toSatisfy(
      (e: unknown) => sourceErrorClass(e) !== undefined,
    );
    sourceFails = false;
    await testConnection(deps, ana, target);
    sourceFails = true;
    await expect(testConnection(deps, ana, target)).rejects.toSatisfy(
      (e: unknown) => sourceErrorClass(e) !== undefined,
    );
    sourceFails = false;
    // Tres pruebas hechas, dos malas y una buena en medio: la cuarta no cabe.
    await expect(testConnection(deps, ana, target)).rejects.toSatisfy(isRateLimited);
    expect(sourceCalls).toBe(3);
  });

  it("al cerrar la ventana vuelve a caber", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < 3; i += 1) await testConnection(deps, ana, target);
    await expect(testConnection(deps, ana, target)).rejects.toSatisfy(isRateLimited);
    clock = new Date(clock.getTime() + HOUR);
    expect((await testConnection(deps, ana, target)).ok).toBe(true);
    expect(sourceCalls).toBe(4);
  });

  it("una persona con diez conexiones guardadas no pasa su tope de toda prueba", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const targets = [];
    for (let i = 0; i < 10; i += 1)
      targets.push(await newConnection(workspaceId, ana, `Fuente ${i}`));
    let rejected = 0;
    // Dos rondas por las diez: cada conexión recibe a lo más dos, bajo su tope por conexión.
    for (const target of [...targets, ...targets]) {
      try {
        await testConnection(deps, ana, target);
      } catch (error) {
        expect(isRateLimited(error)).toBe(true);
        rejected += 1;
      }
    }
    expect(sourceCalls).toBe(LIMITS.perPerson);
    expect(rejected).toBe(20 - LIMITS.perPerson);
  });

  it("los borradores y las pruebas guardadas gastan el mismo tope de la persona", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < 4; i += 1) await testConnectionDraft(deps, ana, draft(workspaceId));
    await testConnection(deps, ana, target);
    await testConnection(deps, ana, target);
    expect(sourceCalls).toBe(6);
    // Seis hechas entre las dos: ni una guardada ni un borrador más.
    await expect(testConnection(deps, ana, target)).rejects.toSatisfy(isRateLimited);
    await expect(testConnectionDraft(deps, ana, draft(workspaceId))).rejects.toSatisfy(
      isRateLimited,
    );
    expect(sourceCalls).toBe(6);
  });

  it("lo compartido de una conexión supera a una persona: ella no deja a las demás sin salida", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const beto = await newAdmin(workspaceId, "beto");
    const carla = await newAdmin(workspaceId, "carla");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < 3; i += 1) await testConnection(deps, ana, target);
    await expect(testConnection(deps, ana, target)).rejects.toSatisfy(isRateLimited);
    // Ana agotó lo suyo y a Beto todavía le caben sus tres... pero la conexión admite cinco.
    await testConnection(deps, beto, target);
    await testConnection(deps, beto, target);
    expect(sourceCalls).toBe(5);
    // Se agotó la llave de todos: Carla no llega a la fuente, y no gastó nada suyo.
    await expect(testConnection(deps, carla, target)).rejects.toSatisfy(isRateLimited);
    expect(sourceCalls).toBe(5);
    const other = await newConnection(workspaceId, carla, "Otra fuente");
    for (let i = 0; i < 3; i += 1) await testConnection(deps, carla, other);
    expect(sourceCalls).toBe(8);
  });

  it("quien no administra recibe 403 y no gasta el cupo de nadie", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const lector = await newAdmin(workspaceId, "lector", "viewer");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < 20; i += 1) {
      await expect(testConnection(deps, lector, target)).rejects.toSatisfy(
        (e: unknown) => isAppError(e) && e.code === "forbidden",
      );
      await expect(testConnectionDraft(deps, lector, draft(workspaceId))).rejects.toSatisfy(
        (e: unknown) => isAppError(e) && e.code === "forbidden",
      );
    }
    expect(sourceCalls).toBe(0);
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.filter((key) => key.includes(lector.userId))).toEqual([]);
    expect(keys.filter((key) => key.includes(target.connectionId))).toEqual([]);
    for (let i = 0; i < 3; i += 1) await testConnection(deps, ana, target);
    expect(sourceCalls).toBe(3);
  });

  it("el número de una conexión de otro espacio no gasta su cupo", async () => {
    const mine = await newWorkspace();
    const theirs = await newWorkspace();
    const ana = await newAdmin(mine, "ana");
    const beto = await newAdmin(theirs, "beto");
    const alien = await newConnection(theirs, beto);
    for (let i = 0; i < 6; i += 1) {
      await expect(
        testConnection(deps, ana, { workspaceId: mine, connectionId: alien.connectionId }),
      ).rejects.toSatisfy((e: unknown) => isAppError(e) && e.code === "not_found");
    }
    expect(sourceCalls).toBe(0);
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.some((key) => key.includes(alien.connectionId))).toBe(false);
    // La conexión ajena conserva todo su cupo.
    for (let i = 0; i < 3; i += 1) await testConnection(deps, beto, alien);
    expect(sourceCalls).toBe(3);
  });

  it("peticiones a la vez de una persona no pasan de su tope", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    const outcomes = await Promise.allSettled(
      Array.from({ length: 20 }, () => testConnection(deps, ana, target)),
    );
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(3);
    expect(sourceCalls).toBe(3);
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") expect(isRateLimited(outcome.reason)).toBe(true);
    }
  });
});

describe("probar datos que no se guardan", () => {
  it("una persona prueba borradores hasta su tope; el siguiente no llega a la fuente", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    for (let i = 0; i < LIMITS.draftPerPerson; i += 1) {
      expect((await testConnectionDraft(deps, ana, draft(workspaceId))).ok).toBe(true);
    }
    expect(sourceCalls).toBe(4);
    await expect(testConnectionDraft(deps, ana, draft(workspaceId))).rejects.toSatisfy(
      isRateLimited,
    );
    expect(sourceCalls).toBe(4);
    // Un borrador no deja fila de auditoría, rechazado o no.
    expect(await testedRows(workspaceId)).toEqual([]);
  });

  it("cambiar de espacio no evade el tope de la persona", async () => {
    const first = await newWorkspace();
    const second = await newWorkspace();
    const ana = await newAdmin(first, "ana");
    const anaInSecond = await alsoIn(second, ana);
    await testConnectionDraft(deps, ana, draft(first));
    await testConnectionDraft(deps, anaInSecond, draft(second));
    await testConnectionDraft(deps, ana, draft(first));
    await testConnectionDraft(deps, anaInSecond, draft(second));
    expect(sourceCalls).toBe(4);
    await expect(testConnectionDraft(deps, ana, draft(first))).rejects.toSatisfy(isRateLimited);
    await expect(testConnectionDraft(deps, anaInSecond, draft(second))).rejects.toSatisfy(
      isRateLimited,
    );
    expect(sourceCalls).toBe(4);
  });

  it("el tope del espacio supera al de una persona y se agota entre varias, sin gastar lo personal", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const beto = await newAdmin(workspaceId, "beto");
    const carla = await newAdmin(workspaceId, "carla");
    for (let i = 0; i < 4; i += 1) await testConnectionDraft(deps, ana, draft(workspaceId));
    await expect(testConnectionDraft(deps, ana, draft(workspaceId))).rejects.toSatisfy(
      isRateLimited,
    );
    // Ana sola no agotó el espacio: Beto todavía prueba.
    for (let i = 0; i < 3; i += 1) await testConnectionDraft(deps, beto, draft(workspaceId));
    expect(sourceCalls).toBe(7);
    await expect(testConnectionDraft(deps, carla, draft(workspaceId))).rejects.toSatisfy(
      isRateLimited,
    );
    expect(sourceCalls).toBe(7);
    // Carla no gastó nada suyo: en otro espacio le caben sus cuatro, y una conexión guardada también.
    const other = await newWorkspace();
    const carlaThere = await alsoIn(other, carla);
    for (let i = 0; i < 4; i += 1) await testConnectionDraft(deps, carlaThere, draft(other));
    expect(sourceCalls).toBe(11);
  });

  it("quien administra un espacio no gasta el cupo de borradores de otro escribiendo su número", async () => {
    const mine = await newWorkspace();
    const theirs = await newWorkspace();
    const ana = await newAdmin(mine, "ana");
    for (let i = 0; i < 10; i += 1) {
      await expect(testConnectionDraft(deps, ana, draft(theirs))).rejects.toSatisfy(
        (e: unknown) => isAppError(e) && e.code === "forbidden",
      );
    }
    expect(sourceCalls).toBe(0);
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.filter((key) => key.includes(theirs))).toEqual([]);
    expect(keys.filter((key) => key.includes(ana.userId))).toEqual([]);
  });

  it("el tope de los borradores no cierra la prueba de las conexiones guardadas", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < 4; i += 1) await testConnectionDraft(deps, ana, draft(workspaceId));
    await expect(testConnectionDraft(deps, ana, draft(workspaceId))).rejects.toSatisfy(
      isRateLimited,
    );
    expect((await testConnection(deps, ana, target)).ok).toBe(true);
    expect(sourceCalls).toBe(5);
  });
});

describe("cambiar a dónde o con qué clave se conecta", () => {
  const changeLimited = (error: unknown): boolean =>
    isRateLimited(error) && isAppError(error) && error.details.reason === "connection_change_limit";

  const catalogDeps = () => ({ ...deps, timeoutMs: 5_000 });

  async function newCataloged(workspaceId: string, owner: Actor, host: string, name: string) {
    const created = await createConnection(deps, owner, {
      workspaceId,
      name,
      connectorId: "catalogada",
      config: { ...config, host },
    });
    return { workspaceId, connectionId: created.id };
  }

  const secretsOf = async (connectionId: string) =>
    (
      await db
        .select({ value: connectionSecret.value })
        .from(connectionSecret)
        .where(eq(connectionSecret.connectionId, connectionId))
    ).map((row) => row.value);

  it("una conexión por destino no sondea más de su tope", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    let rejected = 0;
    for (let i = 0; i < 25; i += 1) {
      try {
        const target = await newCataloged(workspaceId, ana, `destino-${i}.test`, `Fuente ${i}`);
        await refreshCatalog(catalogDeps(), ana, target);
      } catch (error) {
        expect(changeLimited(error)).toBe(true);
        rejected += 1;
      }
    }
    expect(opened).toHaveLength(LIMITS.perPerson);
    expect(rejected).toBe(25 - LIMITS.perPerson);
  });

  it("cambiar la clave y abrir el catálogo no prueba más claves que su tope", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const { id } = await createConnection({ ...deps, testGuard: free }, ana, {
      workspaceId,
      name: "Guardada",
      connectorId: "catalogada",
      config,
    });
    const target = { workspaceId, connectionId: id };
    let rejected = 0;
    for (let i = 0; i < 25; i += 1) {
      try {
        await updateConnection(deps, ana, {
          ...target,
          config: { ...config, password: `intento-${i}` },
        });
        await refreshCatalog(catalogDeps(), ana, target);
      } catch (error) {
        expect(changeLimited(error)).toBe(true);
        rejected += 1;
      }
    }
    expect(opened).toHaveLength(LIMITS.perPersonAndConnection);
    expect(rejected).toBe(25 - LIMITS.perPersonAndConnection);
    // Lo que se rechazó no quedó guardado: abrir de nuevo usa la última clave admitida.
    await refreshCatalog(catalogDeps(), ana, target);
    expect(opened.at(-1)).toBe(`${config.host}|intento-${LIMITS.perPersonAndConnection - 1}`);
  });

  it("escribir la clave que ya está guardada también cuenta: el rechazo no dice cuál es", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    for (let i = 0; i < LIMITS.perPersonAndConnection; i += 1) {
      await updateConnection(deps, ana, { ...target, config });
    }
    const before = await secretsOf(target.connectionId);
    // La correcta y una equivocada reciben lo mismo.
    for (const password of [config.password, "otra-clave"]) {
      await expect(
        updateConnection(deps, ana, { ...target, config: { ...config, password } }),
      ).rejects.toSatisfy(changeLimited);
    }
    expect(await secretsOf(target.connectionId)).toEqual(before);
  });

  it("cambiar el nombre, los límites o guardar sin tocar el destino ni la clave no cuenta", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newConnection(workspaceId, ana);
    const legible = { host: config.host, user: config.user };
    for (let i = 0; i < 20; i += 1) {
      await updateConnection(deps, ana, { ...target, name: `Nombre ${i}` });
      await updateConnection(deps, ana, { ...target, queryLimits: { maxRows: 100 + i } });
      // Lo que envía el formulario al guardar sin escribir la clave.
      await updateConnection(deps, ana, { ...target, config: { ...legible, password: "" } });
    }
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.filter((key) => key.includes(ana.userId))).toEqual([]);
  });

  it("crear, cambiar y probar gastan el mismo tope de la persona", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const target = await newCataloged(workspaceId, ana, "uno.test", "Uno");
    await updateConnection(deps, ana, { ...target, config: { ...config, host: "dos.test" } });
    for (let i = 0; i < 4; i += 1) await testConnectionDraft(deps, ana, draft(workspaceId));
    await expect(testConnectionDraft(deps, ana, draft(workspaceId))).rejects.toSatisfy(
      isRateLimited,
    );
    await expect(newCataloged(workspaceId, ana, "tres.test", "Tres")).rejects.toSatisfy(
      changeLimited,
    );
    await expect(
      updateConnection(deps, ana, { ...target, clearSecrets: ["password"] }),
    ).rejects.toSatisfy(changeLimited);
    // Abrir lo que ya está guardado sigue: lo que se cuenta es escribirlo.
    await refreshCatalog(catalogDeps(), ana, target);
    expect(opened).toEqual([`dos.test|${config.password}`]);
    expect(securityLines).toContainEqual(
      expect.objectContaining({ scope: "connection_write", by: "person", userId: ana.userId }),
    );
  });

  it("quien no administra no gasta cupo al intentar crear o cambiar", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const lector = await newAdmin(workspaceId, "lector", "viewer");
    const target = await newConnection(workspaceId, ana);
    const forbidden = (e: unknown) => isAppError(e) && e.code === "forbidden";
    await expect(newCataloged(workspaceId, lector, "x.test", "X")).rejects.toSatisfy(forbidden);
    await expect(updateConnection(deps, lector, { ...target, config })).rejects.toSatisfy(
      forbidden,
    );
    const keys = (await db.select().from(authThrottle)).map((row) => row.key);
    expect(keys.filter((key) => key.includes(lector.userId))).toEqual([]);
  });
});

describe("lo que queda en el registro de seguridad", () => {
  const eventLines = (name: string) => securityLines.filter((line) => line.msg === name);

  it("un rechazo por una llave personal deja su evento, con quién y por qué llave", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    for (let i = 0; i < 4; i += 1) await testConnectionDraft(deps, ana, draft(workspaceId));
    await testConnectionDraft(deps, ana, draft(workspaceId)).catch(() => {});
    expect(eventLines("request.rate_limited")).toEqual([
      expect.objectContaining({
        scope: "connection_draft",
        by: "draft_person",
        userId: ana.userId,
        workspaceId,
      }),
    ]);
    expect(eventLines("request.rate_limited_shared")).toEqual([]);
  });

  it("agotar lo compartido sale como su propio evento, y no lo tapa una rociada personal", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const beto = await newAdmin(workspaceId, "beto");
    const carla = await newAdmin(workspaceId, "carla");
    for (let i = 0; i < 4; i += 1) await testConnectionDraft(deps, ana, draft(workspaceId));
    for (let i = 0; i < 3; i += 1) await testConnectionDraft(deps, beto, draft(workspaceId));
    await testConnectionDraft(deps, carla, draft(workspaceId)).catch(() => {});
    expect(eventLines("request.rate_limited_shared")).toEqual([
      expect.objectContaining({ scope: "connection_draft", by: "workspace", workspaceId }),
    ]);
  });

  it("el número de conexión que escribe quien pide un borrador no llega al registro si es texto libre", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    const saved = await newConnection(workspaceId, ana);
    for (let i = 0; i < LIMITS.draftPerPerson; i += 1) {
      await testConnectionDraft(deps, ana, draft(workspaceId));
    }
    // Un borrador sobre una guardada lleva su número. El de verdad queda anotado.
    await expect(
      testConnectionDraft(deps, ana, { ...draft(workspaceId), connectionId: saved.connectionId }),
    ).rejects.toSatisfy(isRateLimited);
    expect(eventLines("request.rate_limited")).toEqual([
      expect.objectContaining({ scope: "connection_draft", connectionId: saved.connectionId }),
    ]);

    // El campo es de quien pide: puede traer cualquier texto, y largo. Otra persona, para que la
    // línea no la tape el tope de una por sujeto.
    const beto = await newAdmin(workspaceId, "beto");
    for (let i = 0; i < LIMITS.draftPerWorkspace - LIMITS.draftPerPerson; i += 1) {
      await testConnectionDraft(deps, beto, draft(workspaceId));
    }
    securityLines = [];
    const freeText = `una-clave-pegada-por-error ${"x".repeat(5000)}`;
    await expect(
      testConnectionDraft(deps, beto, { ...draft(workspaceId), connectionId: freeText }),
    ).rejects.toSatisfy(isRateLimited);
    const [line] = eventLines("request.rate_limited_shared");
    expect(line).toMatchObject({ scope: "connection_draft", by: "workspace", userId: beto.userId });
    expect(line).not.toHaveProperty("connectionId");
    const written = JSON.stringify(securityLines);
    expect(written).not.toContain("una-clave-pegada-por-error");
    expect(written.length).toBeLessThan(1000);
  });

  it("el rechazo no escribe la clave, el secreto ni la huella de nadie", async () => {
    const workspaceId = await newWorkspace();
    const ana = await newAdmin(workspaceId, "ana");
    for (let i = 0; i < 5; i += 1)
      await testConnectionDraft(deps, ana, draft(workspaceId)).catch(() => {});
    const written = JSON.stringify(securityLines);
    expect(written).not.toContain(config.password);
    expect(written).not.toContain(config.host);
  });
});
