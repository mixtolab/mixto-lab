/**
 * Datasets and their versions (task 12 of F1). The names, queries and people are made up.
 *
 * The task's condition is the test "publishing a version changes what a viewer sees and leaves
 * another editor's draft intact" (halfway down the file).
 */
import { COMMON_TYPES, type ConnectorRegistry, createConnectorRegistry } from "@mixto/connectors";
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import {
  type Actor,
  DATASET_COLUMN_TYPES,
  type DatasetDefinition,
  emptyDatasetDefinition,
  isAppError,
  OWNER_ROLE,
  plainColumn,
  uuidv7,
} from "@mixto/core";
import {
  auditLog,
  connection,
  type Database,
  dataset,
  datasetDraft,
  datasetVersion,
  member,
  user,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteConnection } from "./connections";
import {
  compareVersions,
  createDataset,
  type DatasetDeps,
  type DatasetUsageProvider,
  deleteDataset,
  getDataset,
  getDatasetUsages,
  getVersion,
  listConnectionChoices,
  listDatasetFolders,
  listDatasets,
  listVersions,
  openDraft,
  publishVersion,
  resolveDataset,
  restoreVersionToDraft,
  saveDraft,
  saveVersion,
  updateDataset,
} from "./datasets";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let deps: DatasetDeps;
let registry: ConnectorRegistry;
let workspaceId: string;
let connectionId: string;
let owner: Actor;
let ana: Actor;
let beto: Actor;
let lector: Actor;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

const failsWith = (code: string, reason?: string) => (e: unknown) =>
  isAppError(e) && e.code === code && (reason === undefined || e.details.reason === reason);

async function newConnection(id = workspaceId, name = `Fuente ${uuidv7()}`): Promise<string> {
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId: id,
      name,
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!c) throw new Error("no connection");
  return c.id;
}

beforeEach(async () => {
  registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  deps = { db, registry };
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  connectionId = await newConnection();
  const [o, a, b, l] = await Promise.all(
    ["olga", "ana", "beto", "lola"].map((n) => insertUser(db, `${n}-${uuidv7()}@ejemplo.test`, n)),
  );
  if (!o || !a || !b || !l) throw new Error("no users");
  owner = await addMember(db, workspaceId, o.id, OWNER_ROLE);
  ana = await addMember(db, workspaceId, a.id, "editor");
  beto = await addMember(db, workspaceId, b.id, "editor");
  lector = await addMember(db, workspaceId, l.id, "viewer");
});

const make = (actor: Actor, change: Partial<Parameters<typeof createDataset>[2]> = {}) =>
  createDataset(deps, actor, {
    workspaceId,
    connectionId,
    name: `Ventas ${uuidv7().slice(-6)}`,
    query: "select 1",
    ...change,
  });

const textParameter = (name: string): DatasetDefinition["parameters"][number] => ({
  name,
  label: null,
  required: false,
  type: "text",
  default: null,
  validation: { minLength: null, maxLength: null },
});

const withParameters = (...names: string[]): DatasetDefinition => ({
  ...emptyDatasetDefinition(),
  parameters: names.map(textParameter),
});

/** Writes someone's draft with another text and returns its new revision. */
async function edit(actor: Actor, datasetId: string, query: string, def?: DatasetDefinition) {
  const draft = await openDraft(deps, actor, { workspaceId, datasetId });
  return saveDraft(deps, actor, {
    workspaceId,
    datasetId,
    query,
    definition: def ?? draft.definition,
    expectedRevision: draft.revision,
  });
}

const auditOf = (action: string) =>
  db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, action)))
    .orderBy(asc(auditLog.id));

describe("crear y mirar datasets", () => {
  it("crea el dataset con el borrador de quien lo crea y lo anota en la auditoría", async () => {
    const d = await make(ana, {
      name: "  Ventas del mes ",
      folder: " Mensual / Ventas ",
      description: "Total por día",
    });
    expect(d).toMatchObject({
      name: "Ventas del mes",
      folder: "Mensual/Ventas",
      description: "Total por día",
      connectionId,
      published: null,
      latestNumber: null,
      hasDraft: true,
    });
    const draft = await openDraft(deps, ana, { workspaceId, datasetId: d.id });
    expect(draft).toMatchObject({ query: "select 1", revision: 1, baseVersion: null, dirty: true });
    const [entry] = await auditOf("dataset.created");
    expect(entry?.entityId).toBe(d.id);
    expect(entry?.actorId).toBe(ana.userId);
  });

  it("el nombre se limpia y no se repite en la misma carpeta, pero sí en otra", async () => {
    await make(ana, { name: "Ventas" });
    await expect(make(ana, { name: "ventas" })).rejects.toSatisfy(
      failsWith("conflict", "name_taken"),
    );
    await expect(make(ana, { name: "" })).rejects.toSatisfy(failsWith("validation_failed"));
    await expect(make(ana, { name: "x".repeat(121) })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
    await expect(make(ana, { name: "con\u0007control" })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
    await expect(make(ana, { name: "Ventas", folder: "a/b/c/d/e" })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
    await make(ana, { name: "Ventas", folder: "Otra" });
  });

  it("lo que no es texto se rechaza como dato inválido, no como falla del servidor", async () => {
    const notText = 7 as unknown as string;
    for (const change of [{ description: notText }, { folder: notText }, { name: notText }]) {
      await expect(make(ana, change)).rejects.toSatisfy(failsWith("validation_failed"));
    }
    const d = await make(ana);
    await expect(
      saveVersion(deps, ana, { workspaceId, datasetId: d.id, note: notText }),
    ).rejects.toSatisfy(failsWith("validation_failed"));
    // A cap that is not a number takes the usual one.
    expect(await listDatasets(deps, ana, workspaceId, { limit: Number.NaN })).toHaveLength(1);
    expect(await listDatasets(deps, ana, workspaceId, { limit: 0 })).toHaveLength(1);
  });

  it("las carpetas no distinguen mayúsculas: la lista junta las que se escribieron distinto", async () => {
    await make(ana, { name: "Uno", folder: "Ventas" });
    await make(ana, { name: "Dos", folder: "VENTAS" });
    await make(ana, { name: "Tres", folder: "Ventas/Mensual" });
    expect(await listDatasetFolders(deps, ana, workspaceId)).toEqual([
      { folder: "VENTAS", count: 2 },
      { folder: "Ventas/Mensual", count: 1 },
    ]);
    expect(await listDatasets(deps, ana, workspaceId, { folder: "ventas" })).toHaveLength(3);
  });

  it("pedir un dataset no depende de cuántos haya ni de su lugar en la lista", async () => {
    const last = await make(ana, { name: "zzz último", folder: "Zeta" });
    await make(ana, { name: "aaa primero" });
    await saveVersion(deps, ana, { workspaceId, datasetId: last.id, publish: true });
    expect(await getDataset(deps, beto, { workspaceId, datasetId: last.id })).toMatchObject({
      id: last.id,
      name: "zzz último",
      published: { number: 1 },
      latestNumber: 1,
      hasDraft: false,
    });
  });

  it("rechaza una conexión de otro espacio o que no existe, y un texto que no se puede guardar", async () => {
    const other = await insertWorkspace(db, `ot-${uuidv7().slice(-8)}`, "XTS");
    const foreign = await newConnection(other);
    await expect(make(ana, { connectionId: foreign })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
    await expect(make(ana, { connectionId: uuidv7() })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
    await expect(make(ana, { connectionId: "no-es-un-id" })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
    await expect(make(ana, { query: "select\u0000 1" })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
    await expect(make(ana, { query: "x".repeat(100_001) })).rejects.toSatisfy(
      failsWith("validation_failed"),
    );
  });

  it("solo quien edita consultas entra: un lector, alguien de otro espacio y un rol viejo no", async () => {
    const d = await make(ana);
    const target = { workspaceId, datasetId: d.id };
    await expect(listDatasets(deps, lector, workspaceId)).rejects.toSatisfy(failsWith("forbidden"));
    await expect(getDataset(deps, lector, target)).rejects.toSatisfy(failsWith("forbidden"));
    await expect(openDraft(deps, lector, target)).rejects.toSatisfy(failsWith("forbidden"));
    await expect(listVersions(deps, lector, target)).rejects.toSatisfy(failsWith("forbidden"));
    await expect(listConnectionChoices(deps, lector, workspaceId)).rejects.toSatisfy(
      failsWith("forbidden"),
    );
    await expect(make(lector)).rejects.toSatisfy(failsWith("forbidden"));
    // Someone from another workspace cannot even ask about this one.
    const otherId = await insertWorkspace(db, `ot-${uuidv7().slice(-8)}`, "XTS");
    const stranger = await insertUser(db, `x-${uuidv7()}@ejemplo.test`, "Ximena");
    const outsider = await addMember(db, otherId, stranger.id, OWNER_ROLE);
    await expect(getDataset(deps, outsider, target)).rejects.toSatisfy(failsWith("forbidden"));
    // An actor built when they were an editor and no longer are: their role is read again.
    await db.update(member).set({ role: "viewer" }).where(eq(member.userId, beto.userId));
    await expect(getDataset(deps, beto, target)).rejects.toSatisfy(failsWith("forbidden"));
    // A dataset of another workspace with that id does not exist for whoever asks about their own.
    await expect(
      getDataset(deps, ana, { workspaceId: otherId, datasetId: d.id }),
    ).rejects.toSatisfy(failsWith("forbidden"));
    await expect(getDataset(deps, owner, { workspaceId, datasetId: uuidv7() })).rejects.toSatisfy(
      failsWith("not_found"),
    );
  });

  it("las conexiones a elegir no traen nada de su configuración", async () => {
    const choices = await listConnectionChoices(deps, ana, workspaceId);
    expect(choices.length).toBeGreaterThan(0);
    for (const c of choices) {
      expect(Object.keys(c).sort()).toEqual(["connectorId", "id", "installed", "name"]);
    }
    expect(choices.find((c) => c.id === connectionId)?.installed).toBe(true);
  });

  it("cambia el nombre, la carpeta, la descripción y la conexión, y anota antes y después", async () => {
    const d = await make(ana, { name: "Ventas" });
    const otherConnection = await newConnection();
    const changed = await updateDataset(deps, beto, {
      workspaceId,
      datasetId: d.id,
      name: "Ventas netas",
      folder: "Finanzas",
      description: "Sin impuestos",
      connectionId: otherConnection,
    });
    expect(changed).toMatchObject({
      name: "Ventas netas",
      folder: "Finanzas",
      description: "Sin impuestos",
      connectionId: otherConnection,
    });
    const [entry] = await auditOf("dataset.updated");
    expect(entry?.before).toMatchObject({ name: "Ventas", folder: null });
    expect(entry?.after).toMatchObject({ name: "Ventas netas", folder: "Finanzas" });
    // Without real changes nothing is noted.
    await updateDataset(deps, beto, { workspaceId, datasetId: d.id, name: "Ventas netas" });
    expect(await auditOf("dataset.updated")).toHaveLength(1);
    // Emptying the folder and the description.
    const cleared = await updateDataset(deps, beto, {
      workspaceId,
      datasetId: d.id,
      folder: null,
      description: null,
    });
    expect(cleared).toMatchObject({ folder: null, description: null });
    // Clashing with another name.
    await make(ana, { name: "Otro" });
    await expect(
      updateDataset(deps, beto, { workspaceId, datasetId: d.id, name: "OTRO" }),
    ).rejects.toSatisfy(failsWith("conflict", "name_taken"));
  });
});

describe("el borrador es de cada persona", () => {
  it("cada editor parte del último punto publicado y nadie ve el borrador de otro", async () => {
    const d = await make(ana, { query: "select 'ana'" });
    const target = { workspaceId, datasetId: d.id };
    // Beto had no draft: starts from empty because there are no versions.
    const empty = await openDraft(deps, beto, target);
    expect(empty).toMatchObject({ query: "", baseVersion: null, dirty: false });
    await saveVersion(deps, ana, { ...target, note: "primera", publish: true });
    // A new editor starts from what is published.
    const caro = await insertUser(db, `caro-${uuidv7()}@ejemplo.test`, "Caro");
    const carolina = await addMember(db, workspaceId, caro.id, "editor");
    const fromPublished = await openDraft(deps, carolina, target);
    expect(fromPublished).toMatchObject({
      query: "select 'ana'",
      baseVersion: { number: 1 },
      dirty: false,
    });
    // Each sees their own.
    await edit(beto, d.id, "select 'beto'");
    expect((await openDraft(deps, ana, target)).query).toBe("select 'ana'");
    expect((await openDraft(deps, beto, target)).query).toBe("select 'beto'");
  });

  it("guardar el borrador sube la revisión, y una revisión vieja se rechaza", async () => {
    const d = await make(ana);
    const target = { workspaceId, datasetId: d.id };
    const first = await openDraft(deps, ana, target);
    const second = await saveDraft(deps, ana, {
      ...target,
      query: "select 2",
      definition: first.definition,
      expectedRevision: first.revision,
    });
    expect(second.revision).toBe(first.revision + 1);
    await expect(
      saveDraft(deps, ana, {
        ...target,
        query: "select 3",
        definition: first.definition,
        expectedRevision: first.revision,
      }),
    ).rejects.toSatisfy(failsWith("conflict", "stale_draft"));
    expect((await openDraft(deps, ana, target)).query).toBe("select 2");
  });

  it("el borrador acepta una forma a medias, pero no un documento mal armado", async () => {
    const d = await make(ana);
    const duplicated = withParameters("region", "region");
    const saved = await edit(ana, d.id, "", duplicated);
    expect(saved.query).toBe("");
    const bad = { parameters: "no", columns: [] } as unknown as DatasetDefinition;
    await expect(edit(ana, d.id, "select 1", bad)).rejects.toSatisfy(
      failsWith("validation_failed", "invalid_definition"),
    );
  });

  it("un borrador escrito por una versión más nueva de la app no se pisa", async () => {
    const d = await make(ana);
    await db
      .update(datasetDraft)
      .set({ definition: { schemaVersion: 99, parameters: [], columns: [] } })
      .where(eq(datasetDraft.datasetId, d.id));
    await expect(openDraft(deps, ana, { workspaceId, datasetId: d.id })).rejects.toSatisfy(
      failsWith("validation_failed", "newer_version"),
    );
    await expect(
      saveDraft(deps, ana, {
        workspaceId,
        datasetId: d.id,
        query: "x",
        definition: emptyDatasetDefinition(),
        expectedRevision: 1,
      }),
    ).rejects.toSatisfy(failsWith("validation_failed", "newer_version"));
  });
});

describe("versiones", () => {
  it("cada guardado crea una versión numerada, e idéntica a la anterior no crea otra", async () => {
    const d = await make(ana, { query: "select 1" });
    const target = { workspaceId, datasetId: d.id };
    const v1 = await saveVersion(deps, ana, { ...target, note: "  la primera " });
    expect(v1).toMatchObject({
      created: true,
      published: false,
      version: { number: 1, note: "la primera" },
    });
    expect(v1.version.author?.id).toBe(ana.userId);
    expect(v1.version.connectorId).toBe("memory-sql");
    expect(v1.version.connectorVersion).toMatch(/^\d/);
    // Without changes in the draft the version is not repeated.
    const again = await saveVersion(deps, ana, target);
    expect(again).toMatchObject({ created: false, version: { id: v1.version.id, number: 1 } });
    await edit(ana, d.id, "select 2");
    const v2 = await saveVersion(deps, ana, target);
    expect(v2).toMatchObject({ created: true, version: { number: 2 } });
    const list = await listVersions(deps, ana, target);
    expect(list.map((v) => v.number)).toEqual([2, 1]);
    expect(list.every((v) => !v.published)).toBe(true);
    const detail = await getVersion(deps, ana, { ...target, versionId: v1.version.id });
    expect(detail.query).toBe("select 1");
    expect(await auditOf("dataset.version_saved")).toHaveLength(2);
  });

  it("cambiar solo el orden de las columnas es un cambio: se guarda como versión nueva", async () => {
    const columns = (...names: string[]): DatasetDefinition => ({
      ...emptyDatasetDefinition(),
      columns: names.map((name) => plainColumn(name, "integer")),
    });
    const d = await make(ana, { definition: columns("a", "b") });
    const target = { workspaceId, datasetId: d.id };
    await saveVersion(deps, ana, target);
    const reordered = await edit(ana, d.id, "select 1", columns("b", "a"));
    expect(reordered.dirty).toBe(true);
    // With unsaved changes, restoring a version does not overwrite them without warning.
    const [v1] = await listVersions(deps, ana, target);
    await expect(
      restoreVersionToDraft(deps, ana, { ...target, versionId: v1?.id ?? "" }),
    ).rejects.toSatisfy(failsWith("conflict", "draft_has_changes"));
    expect(await saveVersion(deps, ana, target)).toMatchObject({
      created: true,
      version: { number: 2 },
    });
  });

  it("borrar a la persona que guardó una versión deja la versión, sin autora", async () => {
    const d = await make(ana);
    const target = { workspaceId, datasetId: d.id };
    const v = await saveVersion(deps, ana, { ...target, publish: true });
    await db.delete(user).where(eq(user.id, ana.userId));
    const detail = await getVersion(deps, beto, { ...target, versionId: v.version.id });
    expect(detail).toMatchObject({ number: 1, author: null, published: true, query: "select 1" });
  });

  it("no se puede guardar como versión un texto vacío, nombres repetidos ni un valor por defecto roto", async () => {
    const d = await make(ana, { query: "" });
    const target = { workspaceId, datasetId: d.id };
    await expect(saveVersion(deps, ana, target)).rejects.toSatisfy(failsWith("validation_failed"));
    await edit(ana, d.id, "select 1", withParameters("a", "a"));
    await expect(saveVersion(deps, ana, target)).rejects.toSatisfy((e) => {
      const problems = isAppError(e) ? e.details.problems : null;
      return (
        failsWith("validation_failed")(e) &&
        Array.isArray(problems) &&
        problems.some((p) => p.field === "parameters[1].name" && p.problem === "duplicate_name")
      );
    });
    await edit(ana, d.id, "select 1", withParameters("a", "b"));
    await saveVersion(deps, ana, target);
  });

  it("los números no se repiten aunque dos personas guarden a la vez", async () => {
    const d = await make(ana, { query: "select 'ana'" });
    const target = { workspaceId, datasetId: d.id };
    await edit(beto, d.id, "select 'beto'");
    const results = await Promise.allSettled([
      saveVersion(deps, ana, target),
      saveVersion(deps, beto, target),
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect((await listVersions(deps, ana, target)).map((v) => v.number)).toEqual([2, 1]);
  });

  it("una versión guardada no se cambia ni con SQL directo", async () => {
    const d = await make(ana);
    const v = await saveVersion(deps, ana, { workspaceId, datasetId: d.id });
    await expect(
      db
        .update(datasetVersion)
        .set({ queryText: "otra" })
        .where(eq(datasetVersion.id, v.version.id)),
    ).rejects.toThrow();
  });

  it("un documento guardado más viejo se abre en la versión de hoy", async () => {
    const d = await make(ana);
    const v = await saveVersion(deps, ana, { workspaceId, datasetId: d.id });
    const detail = await getVersion(deps, ana, {
      workspaceId,
      datasetId: d.id,
      versionId: v.version.id,
    });
    expect(detail.definition).toEqual(emptyDatasetDefinition());
    // A version written by a newer app warns and is not guessed.
    const [row] = await db
      .insert(datasetVersion)
      .values({
        workspaceId,
        datasetId: d.id,
        number: 2,
        queryText: "select 2",
        definition: { schemaVersion: 99, parameters: [], columns: [] },
      })
      .returning();
    await expect(
      getVersion(deps, ana, { workspaceId, datasetId: d.id, versionId: row?.id ?? "" }),
    ).rejects.toSatisfy(failsWith("validation_failed", "newer_version"));
  });
});

describe("publicar", () => {
  it("publicar una versión cambia lo que ve un lector y deja intacto el borrador de otro editor", async () => {
    const d = await make(ana, { query: "select 'v1'" });
    const target = { workspaceId, datasetId: d.id };
    // Nobody sees anything published yet.
    await expect(
      resolveDataset(deps, lector, { ...target, source: "published" }),
    ).rejects.toSatisfy(failsWith("not_found", "not_published"));
    const v1 = await saveVersion(deps, ana, { ...target, publish: true });
    const readerV1 = await resolveDataset(deps, lector, { ...target, source: "published" });
    expect(readerV1).toMatchObject({
      query: "select 'v1'",
      number: 1,
      source: "published",
      connectionId,
    });

    // Beto starts from v1 and works on their own draft, without saving it as a version.
    await edit(beto, d.id, "select 'beto en proceso'", withParameters("region"));
    const betoBefore = await openDraft(deps, beto, target);
    expect(betoBefore).toMatchObject({
      dirty: true,
      publishedChanged: false,
      baseVersion: { number: 1 },
    });

    // Ana publishes a v2.
    await edit(ana, d.id, "select 'v2'");
    const v2 = await saveVersion(deps, ana, { ...target, publish: true, note: "ajuste" });
    expect(v2.published).toBe(true);

    // The viewer sees v2, and the previous version is no longer the published one.
    expect(await resolveDataset(deps, lector, { ...target, source: "published" })).toMatchObject({
      query: "select 'v2'",
      number: 2,
    });
    expect((await listVersions(deps, ana, target)).map((v) => [v.number, v.published])).toEqual([
      [2, true],
      [1, false],
    ]);

    // Beto's draft was left exactly as it was: same text, same parameters, same revision. The only
    // change is that what is published is no longer what they had as base.
    const betoAfter = await openDraft(deps, beto, target);
    expect(betoAfter).toMatchObject({
      query: "select 'beto en proceso'",
      revision: betoBefore.revision,
      baseVersion: { id: v1.version.id },
      dirty: true,
      publishedChanged: true,
    });
    expect(betoAfter.definition).toEqual(betoBefore.definition);
    expect(betoAfter.updatedAt).toEqual(betoBefore.updatedAt);
    // And their draft is still the one that runs when they ask; the viewer cannot ask for it.
    expect(await resolveDataset(deps, beto, { ...target, source: "draft" })).toMatchObject({
      query: "select 'beto en proceso'",
      versionId: null,
      source: "draft",
    });
    await expect(resolveDataset(deps, lector, { ...target, source: "draft" })).rejects.toSatisfy(
      failsWith("forbidden"),
    );
    const published = await auditOf("dataset.published");
    expect(published).toHaveLength(2);
    expect(published[1]?.before).toMatchObject({ number: 1 });
    expect(published[1]?.after).toMatchObject({ number: 2, rollback: false });
  });

  it("lo publicado no sale del espacio: ni a otro espacio ni a quien ya no es miembro", async () => {
    const d = await make(ana);
    const target = { workspaceId, datasetId: d.id };
    await saveVersion(deps, ana, { ...target, publish: true });
    const otherId = await insertWorkspace(db, `ot-${uuidv7().slice(-8)}`, "XTS");
    const stranger = await insertUser(db, `x-${uuidv7()}@ejemplo.test`, "Ximena");
    const outsider = await addMember(db, otherId, stranger.id, OWNER_ROLE);
    for (const source of ["published", "draft"] as const) {
      await expect(resolveDataset(deps, outsider, { ...target, source })).rejects.toSatisfy(
        failsWith("forbidden"),
      );
      // Nor does it serve to know whether an id exists in another workspace.
      await expect(
        resolveDataset(deps, outsider, { workspaceId, datasetId: uuidv7(), source }),
      ).rejects.toSatisfy(failsWith("forbidden"));
    }
    // Whoever stopped being a member neither, even if their actor was built before.
    await db.delete(member).where(eq(member.userId, lector.userId));
    await expect(
      resolveDataset(deps, lector, { ...target, source: "published" }),
    ).rejects.toSatisfy(failsWith("forbidden"));
  });

  it("volver a una versión anterior es publicarla de nuevo, y se anota como regreso", async () => {
    const d = await make(ana, { query: "select 1" });
    const target = { workspaceId, datasetId: d.id };
    const v1 = await saveVersion(deps, ana, { ...target, publish: true });
    await edit(ana, d.id, "select 2");
    await saveVersion(deps, ana, { ...target, publish: true });
    const back = await publishVersion(deps, beto, { ...target, versionId: v1.version.id });
    expect(back).toMatchObject({ number: 1, published: true });
    expect(await resolveDataset(deps, lector, { ...target, source: "published" })).toMatchObject({
      query: "select 1",
      number: 1,
    });
    const published = await auditOf("dataset.published");
    expect(published.at(-1)?.after).toMatchObject({ number: 1, rollback: true });
    // Publishing the one already published does nothing.
    await publishVersion(deps, beto, { ...target, versionId: v1.version.id });
    expect(await auditOf("dataset.published")).toHaveLength(3);
  });

  it("no se publica una versión de otro dataset ni una que no existe", async () => {
    const a = await make(ana);
    const b = await make(ana);
    const vb = await saveVersion(deps, ana, { workspaceId, datasetId: b.id });
    await expect(
      publishVersion(deps, ana, { workspaceId, datasetId: a.id, versionId: vb.version.id }),
    ).rejects.toSatisfy(failsWith("not_found"));
    await expect(
      publishVersion(deps, ana, { workspaceId, datasetId: a.id, versionId: uuidv7() }),
    ).rejects.toSatisfy(failsWith("not_found"));
    await expect(
      publishVersion(deps, lector, { workspaceId, datasetId: a.id, versionId: vb.version.id }),
    ).rejects.toSatisfy(failsWith("forbidden"));
  });

  it("restaurar una versión en el borrador no cambia lo publicado, y no pisa cambios sin avisar", async () => {
    const d = await make(ana, { query: "select 1" });
    const target = { workspaceId, datasetId: d.id };
    const v1 = await saveVersion(deps, ana, { ...target, publish: true });
    await edit(ana, d.id, "select 2");
    await saveVersion(deps, ana, { ...target, publish: true });
    await edit(ana, d.id, "select 3 sin guardar");
    await expect(
      restoreVersionToDraft(deps, ana, { ...target, versionId: v1.version.id }),
    ).rejects.toSatisfy(failsWith("conflict", "draft_has_changes"));
    const restored = await restoreVersionToDraft(deps, ana, {
      ...target,
      versionId: v1.version.id,
      force: true,
    });
    expect(restored).toMatchObject({
      query: "select 1",
      dirty: false,
      baseVersion: { number: 1 },
      publishedChanged: true,
    });
    expect(await resolveDataset(deps, lector, { ...target, source: "published" })).toMatchObject({
      number: 2,
    });
    // With a clean draft it is restored without asking anything.
    const clean = await restoreVersionToDraft(deps, ana, { ...target, versionId: v1.version.id });
    expect(clean.dirty).toBe(false);
    // Whoever never had a draft receives it.
    expect(
      await restoreVersionToDraft(deps, beto, { ...target, versionId: v1.version.id }),
    ).toMatchObject({ query: "select 1", revision: 1 });
  });
});

describe("restaurar sin pisar", () => {
  it("un borrador escrito por una versión más nueva de la app no se pisa ni con force", async () => {
    const d = await make(ana);
    const target = { workspaceId, datasetId: d.id };
    const v1 = await saveVersion(deps, ana, target);
    const newer = { schemaVersion: 99, parameters: [], columns: [] };
    await db
      .update(datasetDraft)
      .set({ definition: newer })
      .where(eq(datasetDraft.datasetId, d.id));
    await expect(
      restoreVersionToDraft(deps, ana, { ...target, versionId: v1.version.id, force: true }),
    ).rejects.toSatisfy(failsWith("validation_failed", "newer_version"));
    const [kept] = await db.select().from(datasetDraft).where(eq(datasetDraft.datasetId, d.id));
    expect(kept?.definition).toEqual(newer);
  });

  it("guardar el borrador y restaurar a la vez: uno de los dos se entera del otro", async () => {
    const d = await make(ana, { query: "select 1" });
    const target = { workspaceId, datasetId: d.id };
    const v1 = await saveVersion(deps, ana, target);
    for (let round = 0; round < 5; round += 1) {
      const draft = await openDraft(deps, ana, target);
      expect(draft.dirty).toBe(false);
      const results = await Promise.allSettled([
        saveDraft(deps, ana, {
          ...target,
          query: `select 'ronda ${round}'`,
          definition: draft.definition,
          expectedRevision: draft.revision,
        }),
        restoreVersionToDraft(deps, ana, { ...target, versionId: v1.version.id }),
      ]);
      // Either the save won and the restore warns there are changes, or the restore won and the
      // save warns its revision is old. Never do both pass in silence.
      const failed = results.filter((r) => r.status === "rejected");
      expect(failed).toHaveLength(1);
      expect(failed[0]?.reason).toSatisfy(
        (e) =>
          failsWith("conflict", "draft_has_changes")(e) || failsWith("conflict", "stale_draft")(e),
      );
      await restoreVersionToDraft(deps, ana, { ...target, versionId: v1.version.id, force: true });
    }
  });
});

describe("comparar", () => {
  it("dice qué cambió en el texto, los parámetros y las columnas", async () => {
    const d = await make(ana, { query: "select a\nfrom ventas\nwhere x = 1" });
    const target = { workspaceId, datasetId: d.id };
    const v1 = await saveVersion(deps, ana, target);
    await edit(ana, d.id, "select a, b\nfrom ventas\nwhere x = {{x}}", {
      parameters: [textParameter("x")],
      columns: [plainColumn("a", "integer")],
      references: [],
      summaryOf: null,
    });
    const v2 = await saveVersion(deps, ana, target);

    const diff = await compareVersions(deps, ana, {
      ...target,
      from: { kind: "version", id: v1.version.id },
      to: { kind: "version", id: v2.version.id },
    });
    expect(diff.identical).toBe(false);
    expect(diff.query.lines).toEqual([
      { kind: "removed", text: "select a" },
      { kind: "added", text: "select a, b" },
      { kind: "same", text: "from ventas" },
      { kind: "removed", text: "where x = 1" },
      { kind: "added", text: "where x = {{x}}" },
    ]);
    expect(diff.parameters.added).toEqual(["x"]);
    expect(diff.columns.added).toEqual([plainColumn("a", "integer")]);

    const same = await compareVersions(deps, ana, {
      ...target,
      from: { kind: "version", id: v1.version.id },
      to: { kind: "version", id: v1.version.id },
    });
    expect(same.identical).toBe(true);
  });

  it("compara con lo publicado y con el borrador propio, nunca con el de otro", async () => {
    const d = await make(ana, { query: "select 1" });
    const target = { workspaceId, datasetId: d.id };
    await expect(
      compareVersions(deps, ana, { ...target, from: { kind: "published" }, to: { kind: "draft" } }),
    ).rejects.toSatisfy(failsWith("not_found", "not_published"));
    await saveVersion(deps, ana, { ...target, publish: true });
    await edit(ana, d.id, "select 'ana'");
    await edit(beto, d.id, "select 'beto'");
    const mine = await compareVersions(deps, ana, {
      ...target,
      from: { kind: "published" },
      to: { kind: "draft" },
    });
    expect(mine.query.lines).toContainEqual({ kind: "added", text: "select 'ana'" });
    const his = await compareVersions(deps, beto, {
      ...target,
      from: { kind: "published" },
      to: { kind: "draft" },
    });
    expect(his.query.lines).toContainEqual({ kind: "added", text: "select 'beto'" });
    // Whoever has no draft cannot compare it.
    await expect(
      compareVersions(deps, owner, {
        ...target,
        from: { kind: "published" },
        to: { kind: "draft" },
      }),
    ).rejects.toSatisfy(failsWith("not_found"));
  });
});

describe("buscar, carpetas y dónde se usa", () => {
  it("busca por nombre y por el texto de la consulta vigente, y el borrador solo para su dueña", async () => {
    const a = await make(ana, {
      name: "Ventas por día",
      folder: "Finanzas/Mensual",
      query: "select total_dia from ventas",
    });
    const b = await make(ana, {
      name: "Clientes",
      folder: "Finanzas",
      query: "select nombre from clientes",
    });
    await make(ana, { name: "Stock" });
    await saveVersion(deps, ana, { workspaceId, datasetId: a.id, publish: true });
    await saveVersion(deps, ana, { workspaceId, datasetId: b.id });

    const names = async (actor: Actor, filter: Parameters<typeof listDatasets>[3]) =>
      (await listDatasets(deps, actor, workspaceId, filter)).map((d) => d.name);

    expect(await names(beto, {})).toEqual(["Stock", "Clientes", "Ventas por día"]);
    expect(await names(beto, { search: "ventas" })).toEqual(["Ventas por día"]);
    expect(await names(beto, { search: "total_dia" })).toEqual(["Ventas por día"]);
    // Without a published one, the text of the last version counts.
    expect(await names(beto, { search: "nombre from" })).toEqual(["Clientes"]);
    // A wildcard is not a wildcard.
    expect(await names(beto, { search: "%" })).toEqual([]);
    expect(await names(beto, { search: "t_tal" })).toEqual([]);
    // Only its owner finds the unsaved draft.
    await edit(ana, a.id, "select secreto_en_borrador");
    expect(await names(ana, { search: "secreto_en_borrador" })).toEqual(["Ventas por día"]);
    expect(await names(beto, { search: "secreto_en_borrador" })).toEqual([]);
    // Folders: a folder includes what is inside.
    expect(await names(beto, { folder: "finanzas" })).toEqual(["Clientes", "Ventas por día"]);
    expect(await names(beto, { folder: "Finanzas/Mensual" })).toEqual(["Ventas por día"]);
    expect(await listDatasetFolders(deps, beto, workspaceId)).toEqual([
      { folder: "Finanzas", count: 1 },
      { folder: "Finanzas/Mensual", count: 1 },
    ]);
  });

  it("la lista dice qué está publicado y si quien pregunta tiene cambios sin guardar", async () => {
    const d = await make(ana, { name: "Lista" });
    await saveVersion(deps, ana, { workspaceId, datasetId: d.id, publish: true });
    const [clean] = await listDatasets(deps, ana, workspaceId);
    expect(clean).toMatchObject({ latestNumber: 1, published: { number: 1 }, hasDraft: false });
    await edit(ana, d.id, "select 'otra cosa'");
    const [dirty] = await listDatasets(deps, ana, workspaceId);
    expect(dirty?.hasDraft).toBe(true);
    const [other] = await listDatasets(deps, beto, workspaceId);
    expect(other?.hasDraft).toBe(false);
  });

  it("borrar un dataset que algo usa pide confirmación y dice qué lo usa", async () => {
    const d = await make(ana, { name: "Usado" });
    const target = { workspaceId, datasetId: d.id };
    await saveVersion(deps, ana, { ...target, publish: true });
    const provider: DatasetUsageProvider = async (_db, usedTarget) =>
      usedTarget.datasetId === d.id ? [{ kind: "page", id: "p1", name: "Resumen de ventas" }] : [];
    const withUsage: DatasetDeps = { ...deps, usageProviders: [provider] };
    expect(await getDatasetUsages(withUsage, ana, target)).toEqual([
      { kind: "page", id: "p1", name: "Resumen de ventas" },
    ]);
    expect(await getDatasetUsages(deps, ana, target)).toEqual([]);
    await expect(deleteDataset(withUsage, beto, target)).rejects.toSatisfy((e) => {
      const usages = isAppError(e) ? e.details.usages : null;
      return failsWith("conflict", "in_use")(e) && Array.isArray(usages) && usages.length === 1;
    });
    await expect(getDataset(deps, ana, target)).resolves.toMatchObject({ id: d.id });
    await deleteDataset(withUsage, beto, { ...target, confirm: true });
    await expect(getDataset(deps, ana, target)).rejects.toSatisfy(failsWith("not_found"));
    expect(
      await db.select().from(datasetVersion).where(eq(datasetVersion.datasetId, d.id)),
    ).toHaveLength(0);
    const [entry] = await auditOf("dataset.deleted");
    expect(entry?.before).toMatchObject({ name: "Usado", versions: 1 });
  });

  it("borra sin preguntar lo que nada usa, con sus versiones y borradores, y solo quien edita", async () => {
    const d = await make(ana);
    const target = { workspaceId, datasetId: d.id };
    await saveVersion(deps, ana, { ...target, publish: true });
    await edit(beto, d.id, "otro");
    await expect(deleteDataset(deps, lector, target)).rejects.toSatisfy(failsWith("forbidden"));
    await deleteDataset(deps, ana, target);
    expect(await db.select().from(dataset).where(eq(dataset.id, d.id))).toHaveLength(0);
    await expect(deleteDataset(deps, ana, target)).rejects.toSatisfy(failsWith("not_found"));
  });

  it("la conexión de un dataset no se borra hasta mover o borrar el dataset", async () => {
    const d = await make(ana);
    await make(ana);
    await expect(db.delete(connection).where(eq(connection.id, connectionId))).rejects.toThrow();
    // Through the connections service, the error says what happens and how many datasets use it.
    const target = { workspaceId, connectionId };
    await expect(deleteConnection({ db, registry }, owner, target)).rejects.toSatisfy(
      (e) => failsWith("conflict", "in_use")(e) && isAppError(e) && e.details.datasets === 2,
    );
    const elsewhere = await newConnection();
    for (const each of await listDatasets(deps, ana, workspaceId)) {
      await updateDataset(deps, ana, { workspaceId, datasetId: each.id, connectionId: elsewhere });
    }
    expect((await getDataset(deps, ana, { workspaceId, datasetId: d.id })).connectionId).toBe(
      elsewhere,
    );
    await deleteConnection({ db, registry }, owner, target);
  });

  it("borrar el espacio se lleva todo, aunque haya datasets con versión publicada", async () => {
    const d = await make(ana);
    await saveVersion(deps, ana, { workspaceId, datasetId: d.id, publish: true });
    await db.delete(workspace).where(eq(workspace.id, workspaceId));
    expect(
      await db.select().from(dataset).where(eq(dataset.workspaceId, workspaceId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(datasetVersion).where(eq(datasetVersion.workspaceId, workspaceId)),
    ).toHaveLength(0);
  });
});

describe("el contrato con los conectores", () => {
  it("los tipos de columna son los diez tipos comunes del contrato", () => {
    expect([...DATASET_COLUMN_TYPES]).toEqual([...COMMON_TYPES]);
  });
});
