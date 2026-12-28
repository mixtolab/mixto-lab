/**
 * Elegir la política de caché (tarea 10 de F1, ADR 0041): la del dataset, la de su conexión y la
 * de la instalación, con la base de verdad. Quién puede cambiarla y qué queda en la auditoría.
 */
import { randomBytes } from "node:crypto";
import { createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
  SAMPLE_PASSWORD,
} from "@mixto/connectors/testing";
import {
  type Actor,
  type CachePolicy,
  createLogger,
  createSecretBox,
  isAppError,
  OWNER_ROLE,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import { type Database, listAudit } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cacheSettingsDto } from "@/lib/cache-api";
import {
  type CacheSettingsDeps,
  getConnectionCacheSettings,
  getDatasetCacheSettings,
  setConnectionCachePolicy,
  setDatasetCachePolicy,
} from "./cache-settings";
import { createConnection } from "./connections";
import { createDataset } from "./datasets";
import { STORED_SECRETS_PURPOSE } from "./secrets";
import { addMember, insertUser, insertWorkspace, roomy } from "./test-helpers";

const box = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

let t: TestDatabase;
let db: Database;
let deps: CacheSettingsDeps;
let workspaceId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let connectionId: string;
let datasetId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  deps = { db, installation: { kind: "duration", seconds: 600 } };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const person = async (name: string, role: string) =>
    addMember(db, workspaceId, (await insertUser(db, `${name}-${uuidv7()}@ejemplo.test`)).id, role);
  owner = await person("ana", OWNER_ROLE);
  editor = await person("beto", "editor");
  viewer = await person("caro", "viewer");
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  const connectionDeps = {
    db,
    box,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
  };
  connectionId = (
    await createConnection(roomy(connectionDeps), owner, {
      workspaceId,
      name: "Tienda",
      connectorId: "memory-sql",
      config: { host: SAMPLE_HOST, port: 7000, user: "lectora", password: SAMPLE_PASSWORD },
    })
  ).id;
  datasetId = (
    await createDataset({ db }, owner, {
      workspaceId,
      connectionId,
      name: "Ventas",
      query: 'select * from "tienda"."clientes"',
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
    })
  ).id;
});

const target = () => ({ workspaceId, datasetId });
const connectionTarget = () => ({ workspaceId, connectionId });

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return error;
  }
  throw new Error("expected an error");
}

describe("la política de un dataset", () => {
  it("sin ninguna propia rige la de la instalación", async () => {
    const settings = await getDatasetCacheSettings(deps, editor, target());
    expect(settings).toMatchObject({
      own: null,
      connection: null,
      effective: { policy: { kind: "duration", seconds: 600 }, source: "installation" },
    });
    // Lo que sale cumple la forma que prometen las rutas.
    expect(cacheSettingsDto.safeParse(settings).success).toBe(true);
  });

  it("elegir la propia manda sobre la de la conexión y la de la instalación", async () => {
    await setConnectionCachePolicy(deps, owner, connectionTarget(), { kind: "none" });
    expect((await getDatasetCacheSettings(deps, editor, target())).effective).toEqual({
      policy: { kind: "none" },
      source: "connection",
    });
    for (const policy of [
      { kind: "duration", seconds: 90 },
      { kind: "daily_at", time: "06:30" },
      { kind: "manual" },
      { kind: "none" },
    ] satisfies CachePolicy[]) {
      const settings = await setDatasetCachePolicy(deps, editor, target(), policy);
      expect(settings.own).toEqual(policy);
      expect(settings.effective).toEqual({ policy, source: "dataset" });
    }
  });

  it("quitar la propia vuelve a heredar", async () => {
    await setDatasetCachePolicy(deps, editor, target(), { kind: "manual" });
    const settings = await setDatasetCachePolicy(deps, editor, target(), null);
    expect(settings.own).toBeNull();
    expect(settings.effective.source).toBe("installation");
  });

  it("rechaza lo que no es una política, con el campo y sin tocar lo guardado", async () => {
    await setDatasetCachePolicy(deps, editor, target(), { kind: "manual" });
    for (const bad of [
      { kind: "duration", seconds: 0 },
      { kind: "duration", seconds: 1.5 },
      { kind: "daily_at", time: "6:30" },
      { kind: "siempre" },
      { kind: "manual", seconds: 5 },
    ]) {
      const error = await failure(setDatasetCachePolicy(deps, editor, target(), bad as never));
      expect(error.details).toMatchObject({ reason: "invalid_cache_policy" });
    }
    expect((await getDatasetCacheSettings(deps, editor, target())).own).toEqual({ kind: "manual" });
  });

  it("quien solo mira no la lee ni la cambia", async () => {
    for (const run of [
      () => getDatasetCacheSettings(deps, viewer, target()),
      () => setDatasetCachePolicy(deps, viewer, target(), { kind: "manual" }),
    ]) {
      expect((await failure(run())).code).toBe("forbidden");
    }
    expect((await getDatasetCacheSettings(deps, owner, target())).own).toBeNull();
  });

  it("un dataset de otro espacio no existe", async () => {
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
    await addMember(db, other, editor.userId, "editor");
    const error = await failure(
      getDatasetCacheSettings(
        deps,
        { ...editor, workspaceId: other },
        { workspaceId: other, datasetId },
      ),
    );
    expect(error.code).toBe("not_found");
    expect(
      (await failure(getDatasetCacheSettings(deps, editor, { workspaceId, datasetId: "x" }))).code,
    ).toBe("not_found");
  });

  it("cada cambio queda en la auditoría con su antes y su después, y repetir no suma", async () => {
    await setDatasetCachePolicy(deps, editor, target(), { kind: "duration", seconds: 60 });
    await setDatasetCachePolicy(deps, editor, target(), { kind: "duration", seconds: 60 });
    await setDatasetCachePolicy(deps, editor, target(), { kind: "manual" });
    const audit = (await listAudit(db, { workspaceId, action: "dataset.updated" })).rows;
    // De la más nueva a la más vieja.
    expect(audit.map((entry) => [entry.before, entry.after])).toEqual([
      [{ cachePolicy: { kind: "duration", seconds: 60 } }, { cachePolicy: { kind: "manual" } }],
      [{ cachePolicy: null }, { cachePolicy: { kind: "duration", seconds: 60 } }],
    ]);
  });
});

describe("la política de una conexión", () => {
  it("la administra quien administra conexiones; quien edita datasets, no", async () => {
    const settings = await setConnectionCachePolicy(deps, owner, connectionTarget(), {
      kind: "daily_at",
      time: "05:00",
    });
    expect(settings.own).toEqual({ kind: "daily_at", time: "05:00" });
    expect((await failure(getConnectionCacheSettings(deps, editor, connectionTarget()))).code).toBe(
      "forbidden",
    );
    expect(
      (
        await failure(
          setConnectionCachePolicy(deps, editor, connectionTarget(), { kind: "manual" }),
        )
      ).code,
    ).toBe("forbidden");
  });

  it("la heredan los datasets sin política propia, y se quita con null", async () => {
    await setConnectionCachePolicy(deps, owner, connectionTarget(), { kind: "manual" });
    expect((await getDatasetCacheSettings(deps, editor, target())).effective).toEqual({
      policy: { kind: "manual" },
      source: "connection",
    });
    await setConnectionCachePolicy(deps, owner, connectionTarget(), null);
    expect((await getDatasetCacheSettings(deps, editor, target())).effective.source).toBe(
      "installation",
    );
  });

  it("deja el cambio en la auditoría de la conexión", async () => {
    await setConnectionCachePolicy(deps, owner, connectionTarget(), { kind: "none" });
    const audit = (await listAudit(db, { workspaceId, action: "connection.updated" })).rows;
    expect(audit[0]).toMatchObject({
      entityId: connectionId,
      before: { cachePolicy: null },
      after: { cachePolicy: { kind: "none" } },
    });
  });
});
