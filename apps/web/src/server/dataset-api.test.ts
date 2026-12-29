/**
 * The JSON routes of datasets, without the HTTP part: what comes out of each operation goes through
 * the output schema (the same the route validates and the editor reads), and the common parts of
 * `api.ts` (reading the body, the address and the errors) are tested with loose requests.
 */
import { createConnectorRegistry } from "@mixto/connectors";
import { createMemorySqlConnector, createSampleSource } from "@mixto/connectors/testing";
import { type Actor, AppError, emptyDatasetDefinition, OWNER_ROLE, uuidv7 } from "@mixto/core";
import { connection, type Database } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  comparisonDto,
  datasetChangeInput,
  datasetSummaryDto,
  draftDto,
  draftInput,
  editorDto,
  listQuery,
  MAX_BODY_BYTES,
  newDatasetInput,
  saveVersionDto,
  saveVersionInput,
  versionDetailDto,
  versionSummaryDto,
} from "@/lib/dataset-api";
import {
  type ApiContext,
  errorResponse,
  invalidBody,
  readBody,
  readOptionalBody,
  readQuery,
  respond,
} from "./api";
import {
  connectionChoices,
  datasetCreate,
  datasetDelete,
  datasetEditor,
  datasetList,
  datasetUpdate,
  draftGet,
  draftSave,
  parseCompareRef,
  versionGet,
  versionPublish,
  versionRestore,
  versionSave,
  versionsCompare,
  versionsList,
} from "./dataset-api";
import type { DatasetDeps } from "./datasets";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let deps: DatasetDeps;
let ctx: ApiContext;
let other: ApiContext;
let connectionId: string;

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  const registry = createConnectorRegistry();
  registry.register(createMemorySqlConnector([createSampleSource()]));
  deps = { db, registry };
  const workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-8)}`, "XTS");
  const [c] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: "Fuente de prueba",
      connectorId: createMemorySqlConnector([createSampleSource()]).manifest.id,
      settingsVersion: 1,
      config: {},
    })
    .returning();
  if (!c) throw new Error("no connection");
  connectionId = c.id;
  const [a, b] = await Promise.all(
    ["ana", "beto"].map((n) => insertUser(db, `${n}-${uuidv7()}@ejemplo.test`, n)),
  );
  if (!a || !b) throw new Error("no users");
  const ana: Actor = await addMember(db, workspaceId, a.id, OWNER_ROLE);
  const beto: Actor = await addMember(db, workspaceId, b.id, "editor");
  ctx = { actor: ana, workspaceId };
  other = { actor: beto, workspaceId };
});

const errorOf = async (run: () => Promise<unknown>): Promise<AppError> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected an AppError");
};

describe("de punta a punta, con los esquemas de salida", () => {
  it("crear, abrir el editor, guardar el borrador, guardar versión, publicar, comparar y volver", async () => {
    const created = datasetSummaryDto.parse(
      await datasetCreate(deps, ctx, { connectionId, name: "Ventas del mes" }),
    );
    expect(created).toMatchObject({ name: "Ventas del mes", hasDraft: false, published: null });

    const editor = editorDto.parse(await datasetEditor(deps, ctx, created.id));
    expect(editor.draft.revision).toBe(1);
    expect(editor.connections.map((c) => c.id)).toContain(connectionId);
    expect(editor.versions).toEqual([]);

    const saved = draftDto.parse(
      await draftSave(deps, ctx, created.id, {
        query: "select total from ventas where dia >= {{desde}}",
        definition: emptyDatasetDefinition(),
        expectedRevision: editor.draft.revision,
      }),
    );
    expect(saved.revision).toBe(2);
    expect(draftDto.parse(await draftGet(deps, ctx, created.id)).query).toContain("{{desde}}");

    const first = saveVersionDto.parse(
      await versionSave(deps, ctx, created.id, {
        note: "Primera",
        expectedRevision: saved.revision,
      }),
    );
    expect(first).toMatchObject({ created: true, published: false });
    expect(first.version.number).toBe(1);

    // Again, without changes: it does not create a new version.
    const again = saveVersionDto.parse(
      await versionSave(deps, ctx, created.id, { note: null, expectedRevision: saved.revision }),
    );
    expect(again).toMatchObject({ created: false });
    expect(again.version.id).toBe(first.version.id);

    const published = versionSummaryDto.parse(
      await versionPublish(deps, ctx, created.id, first.version.id),
    );
    expect(published.published).toBe(true);

    const second = await draftSave(deps, ctx, created.id, {
      query: "select total, tienda from ventas",
      definition: emptyDatasetDefinition(),
      expectedRevision: saved.revision,
    });
    const v2 = await versionSave(deps, ctx, created.id, {
      publish: true,
      expectedRevision: second.revision,
    });
    expect(v2.published).toBe(true);

    const list = z.array(versionSummaryDto).parse(await versionsList(deps, ctx, created.id));
    expect(list.map((v) => [v.number, v.published])).toEqual([
      [2, true],
      [1, false],
    ]);
    expect(
      versionDetailDto.parse(await versionGet(deps, ctx, created.id, first.version.id)).query,
    ).toContain("{{desde}}");

    const diff = comparisonDto.parse(
      await versionsCompare(deps, ctx, created.id, `v:${first.version.id}`, "published"),
    );
    expect(diff.identical).toBe(false);
    expect(diff.query.changed).toBe(true);

    // Going back to the first: it goes to the draft and can be published again.
    const restored = draftDto.parse(
      await versionRestore(deps, ctx, created.id, first.version.id, true),
    );
    expect(restored.query).toContain("{{desde}}");
    expect(restored.baseVersion?.number).toBe(1);
    const back = await versionPublish(deps, ctx, created.id, first.version.id);
    expect(back.published).toBe(true);
  });

  it("la lista busca por texto y por carpeta, y las conexiones se ofrecen para elegir", async () => {
    await datasetCreate(deps, ctx, { connectionId, name: "Ventas", folder: "mensual" });
    await datasetCreate(deps, ctx, { connectionId, name: "Stock", folder: "bodega" });
    const all = z.array(datasetSummaryDto).parse(await datasetList(deps, ctx, {}));
    expect(all.map((d) => d.name).sort()).toEqual(["Stock", "Ventas"]);
    expect((await datasetList(deps, ctx, { search: "vent" })).map((d) => d.name)).toEqual([
      "Ventas",
    ]);
    expect((await datasetList(deps, ctx, { folder: "bodega" })).map((d) => d.name)).toEqual([
      "Stock",
    ]);
    expect((await connectionChoices(deps, ctx))[0]).toMatchObject({
      id: connectionId,
      name: "Fuente de prueba",
    });
  });

  it("el borrador avisa si se publicó otra versión desde que partió, y la carpeta no mira mayúsculas", async () => {
    const d = await datasetCreate(deps, ctx, {
      connectionId,
      name: "Aviso",
      folder: "Ventas/Mensual",
    });
    await datasetCreate(deps, ctx, { connectionId, name: "Otro", folder: "ventas/mensual" });
    // Beto starts from zero, Ana publishes a version afterwards.
    const beto = await datasetEditor(deps, other, d.id);
    expect(beto.draft.publishedChanged).toBe(false);
    const mine = await datasetEditor(deps, ctx, d.id);
    const saved = await draftSave(deps, ctx, d.id, {
      query: "select 1",
      definition: emptyDatasetDefinition(),
      expectedRevision: mine.draft.revision,
    });
    await versionSave(deps, ctx, d.id, { publish: true, expectedRevision: saved.revision });
    expect((await draftGet(deps, other, d.id)).publishedChanged).toBe(true);
    expect((await datasetList(deps, ctx, { folder: "VENTAS" })).map((x) => x.name).sort()).toEqual([
      "Aviso",
      "Otro",
    ]);
  });

  it("cambiar datos y borrar", async () => {
    const d = await datasetCreate(deps, ctx, { connectionId, name: "Viejo" });
    const changed = await datasetUpdate(deps, ctx, d.id, { name: "Nuevo", folder: null });
    expect(changed.name).toBe("Nuevo");
    await datasetDelete(deps, ctx, d.id, false);
    expect((await errorOf(() => datasetEditor(deps, ctx, d.id))).code).toBe("not_found");
  });

  it("cada editor ve su propio borrador", async () => {
    const d = await datasetCreate(deps, ctx, { connectionId, name: "Compartido" });
    const mine = await datasetEditor(deps, ctx, d.id);
    const saved = await draftSave(deps, ctx, d.id, {
      query: "select 'mío'",
      definition: emptyDatasetDefinition(),
      expectedRevision: mine.draft.revision,
    });
    expect(saved.query).toBe("select 'mío'");
    const theirs = await datasetEditor(deps, other, d.id);
    expect(theirs.draft.query).not.toBe("select 'mío'");
  });

  it("un borrador que cambió en otro lado se avisa con su motivo", async () => {
    const d = await datasetCreate(deps, ctx, { connectionId, name: "Cruce" });
    const first = await datasetEditor(deps, ctx, d.id);
    await draftSave(deps, ctx, d.id, {
      query: "select 2",
      definition: emptyDatasetDefinition(),
      expectedRevision: first.draft.revision,
    });
    const stale = await errorOf(() =>
      draftSave(deps, ctx, d.id, {
        query: "select 3",
        definition: emptyDatasetDefinition(),
        expectedRevision: first.draft.revision,
      }),
    );
    expect(stale.details.reason).toBe("stale_draft");
  });
});

describe("referencias de comparación", () => {
  it("entiende published, draft y v:<id>", () => {
    expect(parseCompareRef("published")).toEqual({ kind: "published" });
    expect(parseCompareRef("draft")).toEqual({ kind: "draft" });
    expect(parseCompareRef("v:abc")).toEqual({ kind: "version", id: "abc" });
  });

  it("lo demás es un error de validación", () => {
    for (const bad of [null, "", "v:", "version", "Published", "v"]) {
      expect(() => parseCompareRef(bad)).toThrow(AppError);
    }
  });
});

describe("partes comunes de las rutas", () => {
  const post = (body: string) => new Request("http://x.test/a", { method: "POST", body });

  it("lee el cuerpo y lo valida contra su esquema", async () => {
    const ok = await readBody(
      post(JSON.stringify({ connectionId: "c", name: "n" })),
      newDatasetInput,
    );
    expect(ok).toEqual({ connectionId: "c", name: "n" });
  });

  it("rechaza lo que no es JSON, lo demasiado grande y lo que sobra", async () => {
    const reason = async (promise: Promise<unknown>) =>
      (await errorOf(() => promise)).details.reason;
    expect(await reason(readBody(post("{no"), newDatasetInput))).toBe("invalid_json");
    expect(await reason(readBody(post(" ".repeat(MAX_BODY_BYTES + 1)), newDatasetInput))).toBe(
      "body_too_large",
    );
    // The cap is of bytes, not of letters: a letter with an accent weighs two.
    expect(await reason(readBody(post("á".repeat(MAX_BODY_BYTES / 2 + 1)), newDatasetInput))).toBe(
      "body_too_large",
    );
    // If the request already declares it goes over, it is not even read.
    const declared = new Request("http://x.test/a", {
      method: "POST",
      body: "{}",
      headers: { "content-length": String(MAX_BODY_BYTES + 1) },
    });
    expect(await reason(readBody(declared, newDatasetInput))).toBe("body_too_large");
    expect(
      await reason(readOptionalBody(post(" ".repeat(MAX_BODY_BYTES + 1)), saveVersionInput, {})),
    ).toBe("body_too_large");
    expect(
      await reason(
        readBody(post(JSON.stringify({ connectionId: "c", name: "n", extra: 1 })), newDatasetInput),
      ),
    ).toBe("invalid_fields");
  });

  it("los problemas dicen el campo y qué pasa, nunca el valor", async () => {
    const error = await errorOf(() =>
      readBody(
        post(JSON.stringify({ connectionId: "c", name: 5, secreto: "no-debe-salir" })),
        newDatasetInput,
      ),
    );
    expect(JSON.stringify(error.details)).not.toContain("no-debe-salir");
    expect(error.details.problems).toEqual(
      expect.arrayContaining([{ field: "name", problem: "invalid_type" }]),
    );
  });

  it("un cuerpo vacío vale lo que diga la ruta", async () => {
    expect(await readOptionalBody(post(""), saveVersionInput, {})).toEqual({});
    expect(
      await readOptionalBody(post(JSON.stringify({ publish: true })), saveVersionInput, {}),
    ).toEqual({ publish: true });
    expect(
      (await errorOf(() => readOptionalBody(post("{"), saveVersionInput, {}))).details.reason,
    ).toBe("invalid_json");
  });

  it("la dirección se valida igual", () => {
    expect(readQuery(new Request("http://x.test/a?search=ven&folder=m"), listQuery)).toEqual({
      search: "ven",
      folder: "m",
    });
    expect(() => readQuery(new Request("http://x.test/a?otro=1"), listQuery)).toThrow(AppError);
    expect(() =>
      readQuery(new Request(`http://x.test/a?search=${"a".repeat(201)}`), listQuery),
    ).toThrow(AppError);
  });

  it("los esquemas de entrada son estrictos", () => {
    expect(datasetChangeInput.safeParse({ nombre: "x" }).success).toBe(false);
    expect(draftInput.safeParse({ query: "", definition: emptyDatasetDefinition() }).success).toBe(
      false,
    );
    expect(
      draftInput.safeParse({ query: "", definition: emptyDatasetDefinition(), expectedRevision: 0 })
        .success,
    ).toBe(false);
  });

  it("un error de la app sale con su estado y su código estable", async () => {
    const response = errorResponse(invalidBody("invalid_fields", [{ field: "a", problem: "x" }]));
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: { code: string; details: { reason: string } };
    };
    expect(body.error.code).toBe("validation_failed");
    expect(body.error.details.reason).toBe("invalid_fields");
    const missing = errorResponse(new AppError("not_found", "x"));
    expect(missing.status).toBe(404);
  });

  it("ninguna respuesta se guarda en el camino", () => {
    expect(respond(z.strictObject({ a: z.number() }), { a: 1 }).headers.get("cache-control")).toBe(
      "no-store",
    );
    expect(errorResponse(new AppError("not_found", "x")).headers.get("cache-control")).toBe(
      "no-store",
    );
  });

  it("una respuesta que no calza con su esquema no sale", () => {
    expect(() => respond(z.strictObject({ a: z.number() }), { a: "no" } as never)).toThrow();
  });
});
