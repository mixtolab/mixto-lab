/**
 * Connections and their secrets (task 3 of F1). The keys and sources are made up.
 *
 * The task's condition is the leaked secret test (at the end): a connector that repeats its secrets
 * everywhere goes through each function of the service, and the secret appears in nothing that
 * comes out, nor in the log, nor in the database.
 */
import { randomBytes } from "node:crypto";
import {
  type AnyConnector,
  createConnectorRegistry,
  defineConnector,
  type SettingsUpgrades,
  sourceErrorClass,
  testReport,
  type WriteAccess,
} from "@mixto/connectors";
import {
  createLeakyConnector,
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  LEAKY_BROKEN_USER,
  LEAKY_FIELDS,
  LEAKY_MANIFEST,
  LEAKY_REJECTED_USER,
  leaksIn,
  pastedAddresses,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  isAppError,
  type Logger,
  OWNER_ROLE,
  secretKeyringFrom,
  toPublicError,
  uuidv7,
} from "@mixto/core";
import {
  auditLog,
  connection,
  connectionSecret,
  connectionSecretContext,
  type Database,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openConnectionSession } from "./connection-vault";
import {
  type ConnectionTestDeps,
  createConnection,
  deleteConnection,
  getConnection,
  listConnections,
  testConnection,
  testConnectionDraft,
  updateConnection,
} from "./connections";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomyTestGuard } from "./test-helpers";

const newKey = (id: string) => `${id}:${randomBytes(32).toString("base64")}`;
const boxWith = (key: string) =>
  createSecretBox({ keyring: secretKeyringFrom(key), purpose: STORED_SECRETS_PURPOSE });
const box = boxWith(newKey("k1"));

let t: TestDatabase;
let db: Database;
let lines: string[];
let logger: Logger;
let deps: ConnectionTestDeps;
let workspaceId: string;
let owner: Actor;
let editor: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  lines = [];
  logger = createLogger({ level: "debug", sink: (line) => lines.push(line) });
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  registry.register(createLeakyConnector());
  const network = createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network;
  deps = { db, box, registry, network, logger, testGuard: roomyTestGuard(db) };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const ana = await insertUser(db, `ana-${uuidv7()}@ejemplo.test`, "Ana");
  const beto = await insertUser(db, `beto-${uuidv7()}@ejemplo.test`, "Beto");
  owner = await addMember(db, workspaceId, ana.id, OWNER_ROLE);
  editor = await addMember(db, workspaceId, beto.id, "editor");
});

const failsWith = (code: string, reason?: string) => (e: unknown) =>
  isAppError(e) && e.code === code && (reason === undefined || e.details.reason === reason);

const memoryConfig = (change: Record<string, unknown> = {}) => ({
  host: SAMPLE_HOST,
  user: "lectora",
  password: SAMPLE_PASSWORD,
  ...change,
});

/**
 * One more fake connector, for what the others do not do: with the fields of the leaking one and a
 * readable note, whatever test is passed to it and, if asked, another version of what is saved.
 */
function oddConnector(
  id: string,
  test: AnyConnector["test"],
  extra: {
    settingsVersion?: number;
    upgrades?: SettingsUpgrades;
    requiresReadOnlyCredential?: true;
  } = {},
): AnyConnector {
  return defineConnector({
    manifest: {
      ...LEAKY_MANIFEST,
      id,
      capabilities: [],
      settingsVersion: extra.settingsVersion ?? 1,
      ...(extra.requiresReadOnlyCredential ? { requiresReadOnlyCredential: true } : {}),
      config: {
        fields: [
          ...LEAKY_FIELDS,
          { key: "note", kind: "text", label: { en: "Note", es: "Nota" }, required: false },
        ],
      },
    },
    test,
    async open() {
      return {
        async execute() {
          throw new Error("this pretend connector runs no queries");
        },
        async close() {},
      };
    },
    upgrades: extra.upgrades ?? {},
  });
}

async function newMemoryConnection(name = "Bodega de pruebas") {
  return createConnection(deps, owner, {
    workspaceId,
    name,
    connectorId: "memory-sql",
    config: memoryConfig(),
  });
}

async function secretRows(connectionId: string) {
  return db
    .select()
    .from(connectionSecret)
    .where(eq(connectionSecret.connectionId, connectionId))
    .orderBy(asc(connectionSecret.field));
}

async function auditOf(action: string) {
  return db
    .select()
    .from(auditLog)
    .where(eq(auditLog.workspaceId, workspaceId))
    .then((rows) => rows.filter((row) => row.action === action));
}

describe("guardar una conexión", () => {
  it("los datos legibles van en la conexión y la contraseña, sellada aparte", async () => {
    const created = await newMemoryConnection();
    expect(created).toMatchObject({
      name: "Bodega de pruebas",
      connectorId: "memory-sql",
      installed: true,
      settingsVersion: 2,
      storedSecrets: ["password"],
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora" },
      problem: null,
      lastTest: null,
    });
    expect(created.config).not.toHaveProperty("password");

    const [row] = await db.select().from(connection).where(eq(connection.id, created.id));
    expect(row?.config).toEqual({ host: SAMPLE_HOST, port: 7000, user: "lectora" });
    const [secret] = await secretRows(created.id);
    expect(secret?.value).toMatch(/^mxs1\.k1\./);
    expect(secret?.keyId).toBe("k1");
    const context = connectionSecretContext(workspaceId, created.id, "password");
    expect(await box.open(secret?.value ?? "", context)).toBe(SAMPLE_PASSWORD);

    const [audit] = await auditOf("connection.created");
    expect(audit?.after).toMatchObject({
      name: "Bodega de pruebas",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora" },
      encrypted: ["password"],
    });
  });

  it("rechaza datos que no calzan con el conector, sin guardar nada", async () => {
    const attempt = (config: Record<string, unknown>, connectorId = "memory-sql") =>
      createConnection(deps, owner, { workspaceId, name: "Mala", connectorId, config });
    await expect(attempt(memoryConfig({ password: "" }))).rejects.toSatisfy(
      (e: unknown) =>
        failsWith("validation_failed", "invalid_fields")(e) &&
        isAppError(e) &&
        JSON.stringify(e.details.problems) === '[{"field":"password","problem":"required"}]',
    );
    await expect(attempt(memoryConfig({ port: "no" }))).rejects.toSatisfy(
      failsWith("validation_failed", "invalid_fields"),
    );
    await expect(attempt(memoryConfig(), "retirado")).rejects.toSatisfy(
      failsWith("not_found", "unknown_connector"),
    );
    await expect(
      createConnection(deps, owner, {
        workspaceId,
        name: "  ",
        connectorId: "memory-sql",
        config: memoryConfig(),
      }),
    ).rejects.toSatisfy(failsWith("validation_failed", "invalid_fields"));
    expect(
      await db.select().from(connection).where(eq(connection.workspaceId, workspaceId)),
    ).toEqual([]);
  });

  describe("the address of the server", () => {
    const SECRET = "invented-secret-77";
    const ADDRESS = `postgres://reader:${SECRET}@${SAMPLE_HOST}/sales`;
    const refused = (problem: string) => (e: unknown) =>
      failsWith("validation_failed", "invalid_fields")(e) &&
      isAppError(e) &&
      JSON.stringify(e.details.problems) === JSON.stringify([{ field: "host", problem }]) &&
      !JSON.stringify([toPublicError(e), e.message, e.details]).includes(SECRET);
    /** Everything that is written down: connections, audit log and app log. */
    const written = async () =>
      JSON.stringify([
        await db.select().from(connection).where(eq(connection.workspaceId, workspaceId)),
        await db.select().from(auditLog).where(eq(auditLog.workspaceId, workspaceId)),
        lines,
      ]);
    const storedWith = async (host: string) => {
      const { id } = await newMemoryConnection();
      await db
        .update(connection)
        .set({ config: { host, port: 7000, user: "lectora" } })
        .where(eq(connection.id, id));
      return { workspaceId, connectionId: id };
    };

    it("only a server is accepted when creating, changing and testing, and the rest is kept nowhere", async () => {
      const { id } = await newMemoryConnection();
      for (const host of pastedAddresses(SECRET)) {
        const config = memoryConfig({ host });
        const target = { workspaceId, connectorId: "memory-sql", config };
        for (const attempt of [
          () => createConnection(deps, owner, { ...target, name: "Pasted" }),
          () => testConnectionDraft(deps, owner, target),
          () => updateConnection(deps, owner, { workspaceId, connectionId: id, config }),
          () => testConnectionDraft(deps, owner, { ...target, connectionId: id }),
        ]) {
          // One of them brings a line break, which no field of one line takes.
          const problem = /[\t\n]/.test(host) ? "invalid_characters" : "not_a_server";
          await expect(attempt(), host).rejects.toSatisfy(refused(problem));
        }
      }
      expect(await written()).not.toContain(SECRET);
    });

    it.each([ADDRESS, `DSN=sales;PWD=${SECRET}`, `reader:${SECRET}@${SAMPLE_HOST}.`])(
      "a stored value without the form of its field is not shown nor repeated, and asks to be written again (%#)",
      async (host) => {
        const target = await storedWith(host);
        const seen = await getConnection(deps, owner, target);
        expect(seen).toMatchObject({ problem: null, config: { user: "lectora", port: 7000 } });
        expect(seen.config).not.toHaveProperty("host");
        const used = await testConnection(deps, owner, target).then(
          (report) => report,
          (error: unknown) => toPublicError(error),
        );
        expect(JSON.stringify([seen, used, lines])).not.toContain(SECRET);

        // The name changes as always; saving the settings asks for the address.
        await updateConnection(deps, owner, { ...target, name: "Renamed" });
        const config = { ...seen.config, password: SAMPLE_PASSWORD };
        await expect(updateConnection(deps, owner, { ...target, config })).rejects.toSatisfy(
          refused("address_required"),
        );
        const fixed = await updateConnection(deps, owner, { ...target, config: memoryConfig() });
        expect(fixed).toMatchObject({ problem: null, config: { host: SAMPLE_HOST } });
        expect(await auditOf("connection.updated")).toHaveLength(2);
        expect(await written()).not.toContain(SECRET);
      },
    );
  });

  it("el nombre no se repite en el espacio, sin importar mayúsculas", async () => {
    await newMemoryConnection("Ventas");
    await expect(newMemoryConnection(" VENTAS ")).rejects.toSatisfy(
      failsWith("conflict", "name_taken"),
    );
  });

  it("solo quien administra conexiones las ve y las cambia", async () => {
    const created = await newMemoryConnection();
    const target = { workspaceId, connectionId: created.id };
    await expect(
      createConnection(deps, editor, {
        workspaceId,
        name: "De Beto",
        connectorId: "memory-sql",
        config: memoryConfig(),
      }),
    ).rejects.toSatisfy(failsWith("forbidden"));
    await expect(listConnections(deps, editor, workspaceId)).rejects.toSatisfy(
      failsWith("forbidden"),
    );
    await expect(getConnection(deps, editor, target)).rejects.toSatisfy(failsWith("forbidden"));
    await expect(updateConnection(deps, editor, { ...target, name: "x" })).rejects.toSatisfy(
      failsWith("forbidden"),
    );
    await expect(testConnection(deps, editor, target)).rejects.toSatisfy(failsWith("forbidden"));
    await expect(deleteConnection(deps, editor, target)).rejects.toSatisfy(failsWith("forbidden"));
  });

  it("una conexión de otro espacio o un identificador mal escrito no existen", async () => {
    const created = await newMemoryConnection();
    const otherWorkspace = await insertWorkspace(db, `otro-${uuidv7().slice(-8)}`, "XTS");
    const carla = await insertUser(db, `carla-${uuidv7()}@ejemplo.test`, "Carla");
    const otherOwner = await addMember(db, otherWorkspace, carla.id, OWNER_ROLE);
    await expect(
      getConnection(deps, otherOwner, { workspaceId: otherWorkspace, connectionId: created.id }),
    ).rejects.toSatisfy(failsWith("not_found"));
    await expect(
      getConnection(deps, owner, { workspaceId, connectionId: "no-es-un-id" }),
    ).rejects.toSatisfy(failsWith("not_found"));
  });
});

describe("ver, cambiar y borrar", () => {
  it("la lista dice qué secretos están guardados, nunca su valor", async () => {
    await newMemoryConnection("b fuente");
    await newMemoryConnection("A fuente");
    const list = await listConnections(deps, owner, workspaceId);
    expect(list.map((item) => item.name)).toEqual(["A fuente", "b fuente"]);
    expect(list[0]).toMatchObject({ storedSecrets: ["password"], installed: true, lastTest: null });
    expect(JSON.stringify(list)).not.toContain(SAMPLE_PASSWORD);
  });

  it("cambiar el nombre, o guardar los mismos datos, conserva la contraseña sin escribirla", async () => {
    const created = await newMemoryConnection();
    const target = { workspaceId, connectionId: created.id };
    const sealedBefore = (await secretRows(created.id))[0]?.value;
    const renamed = await updateConnection(deps, owner, { ...target, name: "Otra bodega" });
    expect(renamed.name).toBe("Otra bodega");
    // Only the name: the secret is not even touched.
    expect((await secretRows(created.id))[0]?.value).toBe(sealedBefore);

    const same = await updateConnection(deps, owner, { ...target, config: created.config });
    expect(same.config).toEqual({ host: SAMPLE_HOST, port: 7000, user: "lectora" });
    expect(same.storedSecrets).toEqual(["password"]);
    expect((await testConnection(deps, owner, target)).ok).toBe(true);
    const [audit] = (await auditOf("connection.updated")).slice(-1);
    expect(audit?.after).toMatchObject({ encrypted: ["password"], encryptedChanged: [] });
  });

  it("los límites de las consultas se cambian aparte, sin tocar la contraseña, y quedan en la auditoría", async () => {
    const created = await newMemoryConnection();
    const target = { workspaceId, connectionId: created.id };
    expect(created.queryLimits).toEqual({
      maxRows: null,
      timeoutSeconds: null,
      maxResultMb: null,
      maxReadGb: null,
      maxConcurrent: null,
      confirmReadMb: null,
    });
    const sealedBefore = (await secretRows(created.id))[0]?.value;
    const lowered = await updateConnection(deps, owner, {
      ...target,
      queryLimits: { maxRows: 500, maxConcurrent: 2 },
    });
    expect(lowered.queryLimits).toMatchObject({
      maxRows: 500,
      maxConcurrent: 2,
      timeoutSeconds: null,
    });
    // What is not named does not change; `null` removes it.
    const partial = await updateConnection(deps, owner, {
      ...target,
      queryLimits: { timeoutSeconds: 20, maxRows: null },
    });
    expect(partial.queryLimits).toEqual({
      maxRows: null,
      timeoutSeconds: 20,
      maxResultMb: null,
      maxReadGb: null,
      maxConcurrent: 2,
      confirmReadMb: null,
    });
    expect((await secretRows(created.id))[0]?.value).toBe(sealedBefore);
    const [audit] = (await auditOf("connection.updated")).slice(-1);
    expect(audit?.before).toMatchObject({ queryLimits: { maxRows: 500, timeoutSeconds: null } });
    expect(audit?.after).toMatchObject({ queryLimits: { maxRows: null, timeoutSeconds: 20 } });
    // The read warning threshold is set with the connection, and stays in the audit.
    const warned = await updateConnection(deps, owner, {
      ...target,
      queryLimits: { confirmReadMb: 500 },
    });
    expect(warned.queryLimits).toMatchObject({ confirmReadMb: 500, timeoutSeconds: 20 });
    const [warnAudit] = (await auditOf("connection.updated")).slice(-1);
    expect(warnAudit?.before).toMatchObject({ queryLimits: { confirmReadMb: null } });
    expect(warnAudit?.after).toMatchObject({ queryLimits: { confirmReadMb: 500 } });
    await expect(
      updateConnection(deps, editor, { ...target, queryLimits: { confirmReadMb: 1 } }),
    ).rejects.toSatisfy(failsWith("forbidden"));
    await expect(
      updateConnection(deps, owner, { ...target, queryLimits: { confirmReadMb: 0 } }),
    ).rejects.toThrow();
    expect(
      (await updateConnection(deps, owner, { ...target, queryLimits: { confirmReadMb: null } }))
        .queryLimits.confirmReadMb,
    ).toBeNull();
    // Zero or negative is not valid: the database rejects it.
    await expect(
      updateConnection(deps, owner, { ...target, queryLimits: { maxConcurrent: 0 } }),
    ).rejects.toThrow();
    // Only whoever administers connections.
    await expect(
      updateConnection(deps, editor, { ...target, queryLimits: { maxRows: 1 } }),
    ).rejects.toSatisfy(failsWith("forbidden"));
  });

  it("lo que reciben los agentes se elige aparte, vuelve a lo de la instalación y queda en la auditoría", async () => {
    const created = await newMemoryConnection();
    const target = { workspaceId, connectionId: created.id };
    expect(created.agentOutput).toBeNull();
    const sealedBefore = (await secretRows(created.id))[0]?.value;
    const closed = await updateConnection(deps, owner, { ...target, agentOutput: "structure" });
    expect(closed.agentOutput).toBe("structure");
    // A change that does not name it does not touch it, and choosing the same notes nothing.
    const renamed = await updateConnection(deps, owner, { ...target, name: "Con otro nombre" });
    expect(renamed.agentOutput).toBe("structure");
    const written = (await auditOf("connection.updated")).length;
    await updateConnection(deps, owner, { ...target, agentOutput: "structure" });
    expect(await auditOf("connection.updated")).toHaveLength(written);

    const inherited = await updateConnection(deps, owner, { ...target, agentOutput: null });
    expect(inherited.agentOutput).toBeNull();
    expect((await getConnection(deps, owner, target)).agentOutput).toBeNull();
    const [audit] = (await auditOf("connection.updated")).slice(-1);
    expect(audit?.before).toMatchObject({ agentOutput: "structure" });
    expect(audit?.after).toMatchObject({ agentOutput: null });
    expect((await secretRows(created.id))[0]?.value).toBe(sealedBefore);
    // Only whoever administers connections.
    await expect(
      updateConnection(deps, editor, { ...target, agentOutput: "rows" }),
    ).rejects.toSatisfy(failsWith("forbidden"));
    // What counts as summarized: it starts with the initial value, is changed together and is also
    // noted.
    expect(inherited.agentSummary).toEqual({ minRows: 2, extremes: "ranges" });
    const agentSummary = { minRows: 10, extremes: "none" } as const;
    const strict = await updateConnection(deps, owner, { ...target, agentSummary });
    expect(strict).toMatchObject({ agentOutput: null, agentSummary });
    expect((await auditOf("connection.updated")).at(-1)).toMatchObject({
      before: { agentSummary: { minRows: 2, extremes: "ranges" } },
      after: { agentSummary },
    });
    for (const wrong of ["agent_min_rows = 0", "agent_extremes = 'todo'"]) {
      await expect(
        db.execute(sql.raw(`update connection set ${wrong} where id = '${created.id}'`)),
      ).rejects.toThrow();
    }
    // A level that does not exist is also rejected by the database.
    await expect(
      db.execute(sql`update connection set agent_output = 'todo' where id = ${created.id}`),
    ).rejects.toThrow();
  });

  it("cambiar un dato legible pide escribir de nuevo la contraseña guardada", async () => {
    // If not, whoever administers connections would point a foreign connection to a server of their
    // own and receive there the password, which the app never shows them.
    const created = await newMemoryConnection();
    const target = { workspaceId, connectionId: created.id };
    const needsSecrets = (e: unknown) =>
      failsWith("validation_failed", "secrets_required")(e) &&
      isAppError(e) &&
      JSON.stringify(e.details.problems) === '[{"field":"password","problem":"required"}]';
    for (const change of [{ host: "otro.ejemplo.test" }, { port: 7001 }, { user: "editora" }]) {
      const config = { ...created.config, ...change };
      await expect(updateConnection(deps, owner, { ...target, config })).rejects.toSatisfy(
        needsSecrets,
      );
      // Testing without saving does not send the saved password elsewhere either.
      await expect(
        testConnectionDraft(deps, owner, {
          workspaceId,
          connectorId: "memory-sql",
          connectionId: created.id,
          config,
        }),
      ).rejects.toSatisfy(needsSecrets);
    }
    const [row] = await db.select().from(connection).where(eq(connection.id, created.id));
    expect(row?.config).toEqual({ host: SAMPLE_HOST, port: 7000, user: "lectora" });
    expect(row?.lastTestedAt).toBeNull();

    const changed = await updateConnection(deps, owner, {
      ...target,
      config: memoryConfig({ user: "editora" }),
    });
    expect(changed.config).toEqual({ host: SAMPLE_HOST, port: 7000, user: "editora" });
    expect(changed.storedSecrets).toEqual(["password"]);
    expect((await testConnection(deps, owner, target)).ok).toBe(true);
    const [audit] = (await auditOf("connection.updated")).slice(-1);
    expect(audit?.before).toMatchObject({ config: { user: "lectora" }, encrypted: ["password"] });
    expect(audit?.after).toMatchObject({ config: { user: "editora" }, encryptedChanged: [] });
  });

  it("con los datos legibles iguales, se cambia un secreto y los demás se conservan", async () => {
    const config = { host: "fuente.ejemplo.test", user: "lectora" };
    const created = await createConnection(deps, owner, {
      workspaceId,
      name: "Dos secretos",
      connectorId: "leaky",
      config: { ...config, password: "clave-de-mentira-uno", apiKey: "llave-de-mentira-uno" },
    });
    const target = { workspaceId, connectionId: created.id };
    const open = async () => {
      const out: Record<string, string> = {};
      for (const row of await secretRows(created.id)) {
        const context = connectionSecretContext(workspaceId, created.id, row.field);
        out[row.field] = await box.open(row.value, context);
      }
      return out;
    };
    await updateConnection(deps, owner, {
      ...target,
      config: { ...config, apiKey: "llave-de-mentira-dos" },
    });
    expect(await open()).toEqual({
      password: "clave-de-mentira-uno",
      apiKey: "llave-de-mentira-dos",
    });
    const [audit] = (await auditOf("connection.updated")).slice(-1);
    expect(audit?.after).toMatchObject({ encryptedChanged: ["apiKey"] });

    // With another server, each saved secret is written again or asked to be cleared.
    const moved = { ...config, host: "otra.ejemplo.test", password: "clave-de-mentira-dos" };
    await expect(updateConnection(deps, owner, { ...target, config: moved })).rejects.toSatisfy(
      (e: unknown) =>
        failsWith("validation_failed", "secrets_required")(e) &&
        isAppError(e) &&
        JSON.stringify(e.details.problems) === '[{"field":"apiKey","problem":"required"}]',
    );
    await updateConnection(deps, owner, { ...target, config: moved, clearSecrets: ["apiKey"] });
    expect(await open()).toEqual({ password: "clave-de-mentira-dos" });
  });

  it("un usuario igual a su contraseña se muestra y se guarda tal cual", async () => {
    const config = { host: "fuente.ejemplo.test", user: "misma-palabra" };
    const created = await createConnection(deps, owner, {
      workspaceId,
      name: "Usuario igual a la clave",
      connectorId: "leaky",
      config: { ...config, password: "misma-palabra", apiKey: "llave-de-mentira-uno" },
    });
    expect(created.config).toEqual(config);
    const target = { workspaceId, connectionId: created.id };
    // Clearing a secret does not write the data shown: it leaves the saved ones.
    const cleared = await updateConnection(deps, owner, { ...target, clearSecrets: ["apiKey"] });
    expect(cleared).toMatchObject({ config, storedSecrets: ["password"] });
    const [row] = await db.select().from(connection).where(eq(connection.id, created.id));
    expect(row?.config).toEqual(config);
    const [audit] = (await auditOf("connection.updated")).slice(-1);
    expect(audit?.after).toMatchObject({ config, encryptedChanged: ["apiKey"] });
  });

  it("escribir una contraseña nueva la reemplaza, y se anota qué cambió sin el valor", async () => {
    const created = await newMemoryConnection();
    const target = { workspaceId, connectionId: created.id };
    await updateConnection(deps, owner, {
      ...target,
      config: memoryConfig({ password: "clave-equivocada-1234" }),
    });
    const report = await testConnection(deps, owner, target);
    expect(report.ok).toBe(false);
    expect(report.steps.find((step) => step.status === "failed")?.error?.errorClass).toBe(
      "authentication",
    );
    const [audit] = (await auditOf("connection.updated")).slice(-1);
    expect(audit?.after).toMatchObject({ encryptedChanged: ["password"] });
    expect(JSON.stringify(audit)).not.toContain("clave-equivocada-1234");
    const [row] = await db.select().from(connection).where(eq(connection.id, created.id));
    expect(row).toMatchObject({ lastTestOk: false });
    expect(row?.lastTestedAt).toBeInstanceOf(Date);
  });

  it("solo se borra un secreto optativo; uno obligatorio o un campo legible no", async () => {
    const created = await newMemoryConnection();
    const target = { workspaceId, connectionId: created.id };
    await expect(
      updateConnection(deps, owner, { ...target, clearSecrets: ["password"] }),
    ).rejects.toSatisfy(failsWith("validation_failed", "invalid_fields"));
    await expect(
      updateConnection(deps, owner, { ...target, clearSecrets: ["user"] }),
    ).rejects.toSatisfy(failsWith("validation_failed", "invalid_fields"));
    expect(await secretRows(created.id)).toHaveLength(1);
  });

  it("probar antes de guardar no anota nada; con una conexión, usa su contraseña guardada", async () => {
    const draft = await testConnectionDraft(deps, owner, {
      workspaceId,
      connectorId: "memory-sql",
      config: memoryConfig(),
    });
    expect(draft.ok).toBe(true);
    const created = await newMemoryConnection();
    const withStored = await testConnectionDraft(deps, owner, {
      workspaceId,
      connectorId: "memory-sql",
      connectionId: created.id,
      config: { host: SAMPLE_HOST, user: "lectora" },
    });
    expect(withStored).toMatchObject({ ok: true, writeAccess: "not_detected" });
    expect(
      (await getConnection(deps, owner, { workspaceId, connectionId: created.id })).lastTest,
    ).toBeNull();
    await expect(
      testConnectionDraft(deps, owner, {
        workspaceId,
        connectorId: "leaky",
        connectionId: created.id,
        config: {},
      }),
    ).rejects.toSatisfy(failsWith("validation_failed", "other_connector"));
  });

  it("probar sin guardar deja fuera los secretos que se pidió quitar, sin borrar nada", async () => {
    const config = { host: "fuente.ejemplo.test", user: "lectora" };
    const created = await createConnection(deps, owner, {
      workspaceId,
      name: "Con un secreto optativo",
      connectorId: "leaky",
      config: { ...config, password: "clave-de-mentira-uno", apiKey: "llave-de-mentira-uno" },
    });
    const draft = {
      workspaceId,
      connectorId: "leaky",
      connectionId: created.id,
      config: { ...config, host: "otra.ejemplo.test", password: "clave-de-mentira-uno" },
    };
    // With another server, the saved optional secret is written again or removed.
    await expect(testConnectionDraft(deps, owner, draft)).rejects.toSatisfy(
      failsWith("validation_failed", "secrets_required"),
    );
    const report = await testConnectionDraft(deps, owner, { ...draft, clearSecrets: ["apiKey"] });
    expect(report.steps.length).toBeGreaterThan(0);
    // Testing does not clear: the two secrets stay saved.
    expect(await secretRows(created.id)).toHaveLength(2);
    // The same as on saving: only an optional secret is removed. A mandatory one removed without
    // writing another is missing, and a readable field is not removed.
    const unwritten = { ...draft, config: { ...config, host: "otra.ejemplo.test" } };
    await expect(
      testConnectionDraft(deps, owner, { ...unwritten, clearSecrets: ["password", "apiKey"] }),
    ).rejects.toSatisfy(failsWith("validation_failed", "invalid_fields"));
    await expect(
      testConnectionDraft(deps, owner, { ...draft, clearSecrets: ["user"] }),
    ).rejects.toSatisfy(failsWith("validation_failed", "invalid_fields"));
  });

  it("borrar se lleva sus secretos y lo anota", async () => {
    const created = await newMemoryConnection();
    await deleteConnection(deps, owner, { workspaceId, connectionId: created.id });
    expect(await db.select().from(connection).where(eq(connection.id, created.id))).toEqual([]);
    expect(await secretRows(created.id)).toEqual([]);
    const [audit] = await auditOf("connection.deleted");
    expect(audit?.before).toEqual({ name: "Bodega de pruebas", connectorId: "memory-sql" });
  });
});

describe("un conector que solo consulta con una credencial que no escribe (ADR 0286)", () => {
  const config = { host: "fuente.ejemplo.test", user: "editora", password: "clave-de-mentira-uno" };
  const passed = [{ step: "read", status: "passed" }] as const;

  async function tested(writeAccess: WriteAccess, requiresReadOnlyCredential: boolean) {
    const id = `exigente-${uuidv7().slice(-8)}`;
    deps.registry.register(
      oddConnector(
        id,
        async () => testReport(passed, { writeAccess }),
        requiresReadOnlyCredential ? { requiresReadOnlyCredential } : {},
      ),
    );
    const draft = await testConnectionDraft(deps, owner, { workspaceId, connectorId: id, config });
    const created = await createConnection(deps, owner, {
      workspaceId,
      name: id,
      connectorId: id,
      config,
    });
    const target = { workspaceId, connectionId: created.id };
    const saved = await testConnection(deps, owner, target);
    expect(saved).toEqual(draft);
    const { lastTest } = await getConnection(deps, owner, target);
    const audited = (await auditOf("connection.tested")).slice(-1)[0]?.after;
    return { report: saved, noted: lastTest?.ok, audited };
  }

  it("si la credencial escribe o no se pudo comprobar, la prueba dice que no se consulta y no queda como buena", async () => {
    for (const writeAccess of ["detected", "unknown"] as const) {
      expect(await tested(writeAccess, true)).toEqual({
        report: { ok: true, steps: passed, writeAccess, queriesRefused: true },
        noted: false,
        audited: { ok: false },
      });
    }
  });

  it("con una que no escribe, o si el conector no lo pide, todo sigue igual", async () => {
    for (const [writeAccess, required] of [
      ["not_detected", true],
      ["detected", false],
      ["unknown", false],
    ] as const) {
      expect(await tested(writeAccess, required)).toEqual({
        report: { ok: true, steps: passed, writeAccess },
        noted: true,
        audited: { ok: true },
      });
    }
  });
});

describe("el plazo de la prueba", () => {
  const config = { host: "fuente.ejemplo.test", user: "lectora", password: "clave-de-mentira-uno" };

  it("se cumple aunque el conector no mire la señal, y queda anotado que falló", async () => {
    deps.registry.register(oddConnector("sorda", () => new Promise(() => {})));
    const hurried = { ...deps, testTimeoutMs: 40 };
    const created = await createConnection(hurried, owner, {
      workspaceId,
      name: "Fuente sorda",
      connectorId: "sorda",
      config,
    });
    const target = { workspaceId, connectionId: created.id };
    await expect(testConnection(hurried, owner, target)).rejects.toSatisfy(
      (e: unknown) => sourceErrorClass(e) === "timeout",
    );
    const [row] = await db.select().from(connection).where(eq(connection.id, created.id));
    expect(row).toMatchObject({ lastTestOk: false });
    await expect(
      testConnectionDraft(hurried, owner, { workspaceId, connectorId: "sorda", config }),
    ).rejects.toSatisfy((e: unknown) => sourceErrorClass(e) === "timeout");
  });

  it("si quien pidió la prueba la cancela, se deja de esperar con su motivo", async () => {
    deps.registry.register(oddConnector("sorda", () => new Promise(() => {})));
    const controller = new AbortController();
    const pending = testConnectionDraft(deps, owner, {
      workspaceId,
      connectorId: "sorda",
      config,
      signal: controller.signal,
    });
    const reason = new Error("la persona cerró la pantalla");
    setTimeout(() => controller.abort(reason), 30);
    await expect(pending).rejects.toBe(reason);
  });

  it("probar no cambia la hora del último cambio de la conexión", async () => {
    const created = await newMemoryConnection();
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect((await testConnection(deps, owner, { workspaceId, connectionId: created.id })).ok).toBe(
      true,
    );
    const [row] = await db.select().from(connection).where(eq(connection.id, created.id));
    expect(row?.lastTestedAt).toBeInstanceOf(Date);
    expect(row?.updatedAt).toEqual(created.updatedAt);
  });
});

describe("lo guardado con otra versión, otra llave u otro conector", () => {
  /** Saves a connection by hand, as an earlier version would have left it. */
  async function storeRaw(options: {
    connectorId: string;
    settingsVersion: number;
    config: Record<string, unknown>;
    password: string;
    sealWith?: ReturnType<typeof boxWith>;
  }) {
    const id = uuidv7();
    await db.insert(connection).values({
      id,
      workspaceId,
      name: `Antigua ${id}`,
      connectorId: options.connectorId,
      settingsVersion: options.settingsVersion,
      config: options.config,
    });
    const sealer = options.sealWith ?? box;
    const value = await sealer.seal(
      options.password,
      connectionSecretContext(workspaceId, id, "password"),
    );
    await db.insert(connectionSecret).values({
      workspaceId,
      connectionId: id,
      field: "password",
      value,
      keyId: sealer.keyIdOf(value),
    });
    return { workspaceId, connectionId: id };
  }

  it("lo guardado con la versión 1 se lee en la de hoy y se guarda así al cambiarlo", async () => {
    const target = await storeRaw({
      connectorId: "memory-sql",
      settingsVersion: 1,
      config: { server: SAMPLE_HOST, port: 7000, user: "lectora" },
      password: SAMPLE_PASSWORD,
    });
    const detail = await getConnection(deps, owner, target);
    expect(detail).toMatchObject({
      settingsVersion: 1,
      problem: null,
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora" },
    });
    expect((await testConnection(deps, owner, target)).ok).toBe(true);
    const updated = await updateConnection(deps, owner, { ...target, config: detail.config });
    expect(updated.settingsVersion).toBe(2);
    const [row] = await db.select().from(connection).where(eq(connection.id, target.connectionId));
    expect(row?.config).toEqual({ host: SAMPLE_HOST, port: 7000, user: "lectora" });
  });

  it("un secreto que no abre se avisa, no se prueba, y se arregla escribiéndolo de nuevo", async () => {
    const target = await storeRaw({
      connectorId: "memory-sql",
      settingsVersion: 2,
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora" },
      password: SAMPLE_PASSWORD,
      sealWith: boxWith(newKey("k9")),
    });
    const detail = await getConnection(deps, owner, target);
    expect(detail).toMatchObject({ problem: "unreadable_secrets", storedSecrets: ["password"] });
    expect(detail.config).toEqual({ host: SAMPLE_HOST, port: 7000, user: "lectora" });
    await expect(testConnection(deps, owner, target)).rejects.toSatisfy(
      failsWith("validation_failed", "unreadable_secrets"),
    );
    await expect(
      updateConnection(deps, owner, { ...target, config: detail.config }),
    ).rejects.toSatisfy(failsWith("validation_failed", "secrets_required"));
    const fixed = await updateConnection(deps, owner, {
      ...target,
      config: { ...detail.config, password: SAMPLE_PASSWORD },
    });
    expect(fixed.problem).toBeNull();
    expect((await testConnection(deps, owner, target)).ok).toBe(true);
  });

  it("un secreto optativo que no abre no se pierde sin pedirlo: se escribe de nuevo o se borra", async () => {
    const target = await storeRaw({
      connectorId: "leaky",
      settingsVersion: 1,
      config: { host: "fuente.ejemplo.test", user: "lectora" },
      password: "clave-de-mentira-uno",
    });
    const lost = boxWith(newKey("k9"));
    const sealed = await lost.seal(
      "llave-de-mentira-uno",
      connectionSecretContext(workspaceId, target.connectionId, "apiKey"),
    );
    await db.insert(connectionSecret).values({
      ...target,
      field: "apiKey",
      value: sealed,
      keyId: lost.keyIdOf(sealed),
    });
    const detail = await getConnection(deps, owner, target);
    expect(detail).toMatchObject({
      problem: "unreadable_secrets",
      storedSecrets: ["apiKey", "password"],
    });
    // Not even the password, which does open, is used again: what was saved was not read whole.
    await expect(
      updateConnection(deps, owner, { ...target, config: detail.config }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        failsWith("validation_failed", "secrets_required")(e) &&
        isAppError(e) &&
        JSON.stringify(e.details.problems) ===
          '[{"field":"apiKey","problem":"required"},{"field":"password","problem":"required"}]',
    );
    const config = { ...detail.config, password: "clave-de-mentira-uno" };
    await expect(updateConnection(deps, owner, { ...target, config })).rejects.toSatisfy(
      failsWith("validation_failed", "secrets_required"),
    );
    expect(await secretRows(target.connectionId)).toHaveLength(2);
    const fixed = await updateConnection(deps, owner, {
      ...target,
      config,
      clearSecrets: ["apiKey"],
    });
    expect(fixed).toMatchObject({ problem: null, storedSecrets: ["password"] });
  });

  it("lo guardado con una versión más nueva del conector no se guarda encima", async () => {
    const stored = { host: SAMPLE_HOST, port: 7000, user: "lectora", futuro: "algo" };
    const target = await storeRaw({
      connectorId: "memory-sql",
      settingsVersion: 3,
      config: stored,
      password: SAMPLE_PASSWORD,
    });
    const detail = await getConnection(deps, owner, target);
    expect(detail).toMatchObject({ problem: "newer_version", settingsVersion: 3, config: stored });
    await expect(
      updateConnection(deps, owner, { ...target, config: memoryConfig() }),
    ).rejects.toSatisfy(failsWith("validation_failed", "newer_version"));
    await expect(
      updateConnection(deps, owner, { ...target, clearSecrets: ["password"] }),
    ).rejects.toSatisfy(failsWith("validation_failed", "newer_version"));
    // The name is not part of the connector's saved data: it can be changed.
    await updateConnection(deps, owner, { ...target, name: "Con otro nombre" });
    const [row] = await db.select().from(connection).where(eq(connection.id, target.connectionId));
    expect(row).toMatchObject({ name: "Con otro nombre", settingsVersion: 3, config: stored });
    expect(await secretRows(target.connectionId)).toHaveLength(1);
  });

  it("si una conversión deja un secreto en un campo legible, no se muestra", async () => {
    deps.registry.register(
      oddConnector("conversora", async () => testReport([]), {
        settingsVersion: 2,
        upgrades: { 1: { config: (old) => ({ ...old, note: `antes era ${old.password}` }) } },
      }),
    );
    const target = await storeRaw({
      connectorId: "conversora",
      settingsVersion: 1,
      config: { host: "fuente.ejemplo.test", user: "clave-de-mentira-uno" },
      password: "clave-de-mentira-uno",
    });
    const detail = await getConnection(deps, owner, target);
    expect(detail.problem).toBeNull();
    // The user was already saved readable: it is shown even if it is equal to the password.
    expect(detail.config).toEqual({
      host: "fuente.ejemplo.test",
      user: "clave-de-mentira-uno",
      note: "antes era [redacted]",
    });
  });

  it("un secreto guardado que una conversión pasó a un campo legible sigue sin salir", async () => {
    // The `token` field was saved encrypted. Today's version carries it in `note`, which is
    // readable: the manifest no longer marks it as secret, but its value is still the saved secret.
    const TOKEN = "ficha-vieja-de-mentira-7788";
    deps.registry.register(
      oddConnector(
        "mudada",
        async (config, context) => {
          context.log.info(`testing with note ${config.note}`);
          return testReport([], { sourceVersion: `mudada 2 (${config.note})` });
        },
        {
          settingsVersion: 2,
          upgrades: { 1: { config: ({ token, ...rest }) => ({ ...rest, note: token }) } },
        },
      ),
    );
    const target = await storeRaw({
      connectorId: "mudada",
      settingsVersion: 1,
      config: { host: "fuente.ejemplo.test", user: "lectora" },
      password: "clave-de-mentira-uno",
    });
    const sealed = await box.seal(
      TOKEN,
      connectionSecretContext(workspaceId, target.connectionId, "token"),
    );
    await db.insert(connectionSecret).values({
      ...target,
      field: "token",
      value: sealed,
      keyId: box.keyIdOf(sealed),
    });
    const detail = await getConnection(deps, owner, target);
    expect(detail).toMatchObject({ problem: null, config: { note: "[redacted]" } });
    const report = await testConnection(deps, owner, target);
    expect(report.sourceVersion).toBe("mudada 2 ([redacted])");
    const vault = { db, box, registry: deps.registry, network: deps.network, log: logger };
    const signal = new AbortController().signal;
    const { connector } = await openConnectionSession(vault, { ...target, signal });
    const again = await connector.test(
      { host: "fuente.ejemplo.test", user: "lectora", password: "x", note: TOKEN },
      { signal, network: deps.network, log: logger },
    );
    expect(leaksIn([detail, report, again, lines], [TOKEN])).toEqual([]);
  });

  it("una conexión cuyo conector no está instalado se ve, sin poder probarla", async () => {
    const target = await storeRaw({
      connectorId: "retirado",
      settingsVersion: 1,
      config: { host: SAMPLE_HOST },
      password: SAMPLE_PASSWORD,
    });
    expect(await getConnection(deps, owner, target)).toMatchObject({
      installed: false,
      problem: "unknown_connector",
      config: { host: SAMPLE_HOST },
    });
    await expect(testConnection(deps, owner, target)).rejects.toSatisfy(
      failsWith("not_found", "unknown_connector"),
    );
  });
});

describe("prueba del secreto filtrado", () => {
  /** Secrets with everything that changes on writing them elsewhere. */
  const PASSWORD = `Cl@ve "rara" 'con' /barras\\ y +más&=?#`;
  const NEW_PASSWORD = "otra-clave-filtrable-%41-9z";
  const API_KEY = "llave-api-inventada-0a1b2c3d";
  const PRIVATE_KEY = [
    "-----BEGIN LLAVE INVENTADA-----",
    "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0MjQy",
    "MDEyMzQ1Njc4OWFiY2RlZmdoaWprbG1ub3BxcnN0",
    "-----END LLAVE INVENTADA-----",
  ].join("\n");
  const SECRETS = [PASSWORD, NEW_PASSWORD, API_KEY, PRIVATE_KEY];

  const leakyConfig = (user: string, secrets = true) => ({
    host: "fuente.ejemplo.test",
    user,
    ...(secrets ? { password: PASSWORD, apiKey: API_KEY, privateKey: PRIVATE_KEY } : {}),
  });

  it("ningún secreto sale por lo que devuelve, lanza, escribe o guarda la app", async () => {
    const outputs: unknown[] = [];
    const errors: unknown[] = [];
    const keep = async <T>(run: () => Promise<T>): Promise<T> => {
      const value = await run();
      outputs.push(value);
      return value;
    };
    const fail = async (run: () => Promise<unknown>): Promise<void> => {
      try {
        outputs.push(await run());
      } catch (error) {
        errors.push(error);
        return;
      }
      throw new Error("expected this call to fail");
    };

    // Create, view and list.
    const created = await keep(() =>
      createConnection(deps, owner, {
        workspaceId,
        name: "Fuente que filtra",
        connectorId: "leaky",
        config: leakyConfig("lectora"),
      }),
    );
    const target = { workspaceId, connectionId: created.id };
    await keep(() => getConnection(deps, owner, target));
    await keep(() => listConnections(deps, owner, workspaceId));

    // Test: fine, with the credential rejected and with the connector broken.
    await keep(() => testConnection(deps, owner, target));
    // Changing a readable value without writing the secrets does not pass, and the error does not
    // bring them.
    await fail(() =>
      updateConnection(deps, owner, { ...target, config: leakyConfig(LEAKY_REJECTED_USER, false) }),
    );
    await keep(() =>
      updateConnection(deps, owner, { ...target, config: leakyConfig(LEAKY_REJECTED_USER) }),
    );
    const rejected = await keep(() => testConnection(deps, owner, target));
    expect(rejected.ok).toBe(false);
    await keep(() =>
      testConnectionDraft(deps, owner, {
        workspaceId,
        connectorId: "leaky",
        config: leakyConfig(LEAKY_REJECTED_USER),
      }),
    );
    await keep(() =>
      updateConnection(deps, owner, { ...target, config: leakyConfig(LEAKY_BROKEN_USER) }),
    );
    // Without saving, with the saved secrets.
    await fail(() =>
      testConnectionDraft(deps, owner, {
        workspaceId,
        connectorId: "leaky",
        connectionId: created.id,
        config: leakyConfig(LEAKY_BROKEN_USER, false),
      }),
    );
    await fail(() => testConnection(deps, owner, target));

    // Badly written data: the error names the field, never what was written.
    await fail(() =>
      createConnection(deps, owner, {
        workspaceId,
        name: "Otra",
        connectorId: "leaky",
        config: { ...leakyConfig("lectora"), extra: PASSWORD, user: API_KEY.repeat(100) },
      }),
    );

    // Open a session as the engine will, and use it.
    const vault = { db, box, registry: deps.registry, network: deps.network, log: logger };
    const signal = new AbortController().signal;
    await keep(() =>
      updateConnection(deps, owner, { ...target, config: leakyConfig(LEAKY_REJECTED_USER) }),
    );
    await fail(() => openConnectionSession(vault, { ...target, signal }));
    await keep(() => updateConnection(deps, owner, { ...target, config: leakyConfig("lectora") }));
    const { session } = await openConnectionSession(vault, { ...target, signal });
    const limits = { maxRows: 10, maxBatchRows: 10, timeoutMs: 10_000 };
    const { execute, start, check, stop } = session;
    if (!execute || !start || !check || !stop) throw new Error("the leaky session lost a method");
    const cursor = await execute({ sql: "select 1", params: [], limits }, { signal });
    await fail(() => cursor.next());
    await fail(async () => cursor.stats());
    await fail(() => start({ sql: "select 1", params: [], limits }, { signal }));
    await fail(() => check({ job: "uno" }, { signal }));
    await fail(() => stop({ job: "uno" }, { signal }));
    await fail(() => session.close());

    // Change the password and delete.
    await keep(() =>
      updateConnection(deps, owner, {
        ...target,
        config: { ...leakyConfig("lectora", false), password: NEW_PASSWORD },
      }),
    );
    await keep(() => getConnection(deps, owner, target));
    const sealed = await secretRows(created.id);

    // How a route would respond and note each failure.
    for (const error of errors) {
      outputs.push(toPublicError(error));
      logger.error("connection.failed", { error });
    }

    expect(errors.length).toBe(11);
    expect(leaksIn(outputs, SECRETS)).toEqual([]);
    expect(leaksIn(errors, SECRETS)).toEqual([]);
    expect(lines.length).toBeGreaterThan(10);
    expect(leaksIn(lines, SECRETS)).toEqual([]);

    // In the database: neither in the connection, nor in the audit; the secrets, only sealed.
    const stored = [
      await db.select().from(connection),
      await db.select().from(connectionSecret),
      await db.select().from(auditLog),
    ];
    expect(leaksIn(stored, SECRETS)).toEqual([]);
    const opened = new Map<string, string>();
    for (const row of sealed) {
      const context = connectionSecretContext(workspaceId, created.id, row.field);
      opened.set(row.field, await box.open(row.value, context));
    }
    expect(Object.fromEntries(opened)).toEqual({
      apiKey: API_KEY,
      password: NEW_PASSWORD,
      privateKey: PRIVATE_KEY,
    });

    await deleteConnection(deps, owner, target);
    expect(await secretRows(created.id)).toEqual([]);
    expect(leaksIn(await db.select().from(auditLog), SECRETS)).toEqual([]);
  });

  it("sin la envoltura, el mismo conector sí filtra: la prueba de arriba mira donde hay que mirar", async () => {
    const context = createTestContext();
    const config = { ...leakyConfig(LEAKY_REJECTED_USER), password: PASSWORD };
    const report = await createLeakyConnector().test(config, context);
    expect(leaksIn(report, SECRETS)).not.toEqual([]);
    expect(leaksIn(context.logged, SECRETS)).not.toEqual([]);
  });
});
