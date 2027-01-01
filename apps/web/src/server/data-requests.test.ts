/**
 * What is asked for about the data by whoever uses it and does not change it (ADR 0393): what each one
 * reaches, who answers, and that a measure that is accepted goes in its model with its request.
 * The data is from a made-up library.
 */
import { POSTGRES_MANIFEST } from "@mixto/connector-postgres";
import { type Actor, DATA_REQUESTS_OPEN_MAX, OWNER_ROLE, plainColumn, uuidv7 } from "@mixto/core";
import { emptyDataModel } from "@mixto/core/data-model";
import { parseFormula } from "@mixto/core/formula";
import { auditLog, connection, type Database, dataRequest, page } from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newDataRequestInput } from "@/lib/data-requests/api";
import {
  createDataModel,
  getDataModelVersion,
  listDataModels,
  openDataModelDraft,
  publishedDataModel,
  saveDataModelDraft,
  saveDataModelVersion,
} from "./data-models";
import {
  createDataRequest,
  decideDataRequest,
  listDataRequests,
  withdrawDataRequest,
} from "./data-requests";
import {
  createDataset,
  getDataset,
  listConnectionChoices,
  listDatasets,
  publishedDefinition,
  saveVersion,
} from "./datasets";
import { datasetsOfModel } from "./model-datasets";
import { addMember, insertUser, insertWorkspace } from "./test-helpers";

let t: TestDatabase;
let db: Database;
let workspaceId: string;
let owner: Actor;
/** Change the data. */
let editor: Actor;
/** Use it. */
let ines: Actor;
let juan: Actor;
/** Only reads pages. */
let viewer: Actor;
let books: string;
let drafted: string;
let library: string;
let reading: string;

const models = () => ({ db, dialectOf: () => POSTGRES_MANIFEST.dialect });
const deps = () => ({ db, models: models() });
const person = async (role: string, name = role, space = workspaceId) =>
  addMember(db, space, (await insertUser(db, `${uuidv7()}@ejemplo.test`, name)).id, role);

beforeAll(async () => {
  t = await createTestDatabase();
  db = t.db;
});
afterAll(async () => {
  await t?.drop();
});

beforeEach(async () => {
  workspaceId = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
  [owner, editor, ines, juan, viewer] = await Promise.all([
    person(OWNER_ROLE, "Olga"),
    person("editor", "Elsa"),
    person("page_editor", "Inés"),
    person("page_editor", "Juan"),
    person("viewer", "Vera"),
  ]);
  const source = async (name: string) => {
    const [row] = await db
      .insert(connection)
      .values({ workspaceId, name, connectorId: "memory-sql", settingsVersion: 1, config: {} })
      .returning({ id: connection.id });
    if (!row) throw new Error("no connection");
    return row.id;
  };
  const table = async (name: string, connectionId: string, publish: boolean) => {
    const { id } = await createDataset({ db }, owner, {
      workspaceId,
      connectionId,
      name,
      query: "select secreto from libros",
      definition: {
        parameters: [],
        columns: [
          plainColumn("code", "integer"),
          { ...plainColumn("title", "text"), label: "Título" },
        ],
        references: [],
        summaryOf: null,
      },
    });
    if (publish) await saveVersion({ db }, owner, { workspaceId, datasetId: id, publish: true });
    return id;
  };
  books = await table("Libros", await source("Archivo"), true);
  drafted = await table("Por publicar", await source("Bodega"), false);
  library = (await createDataModel({ db }, owner, { workspaceId, name: "Biblioteca" })).id;
  const target = { workspaceId, modelId: library };
  const { revision } = await openDataModelDraft({ db }, owner, target);
  await saveDataModelDraft({ db }, owner, {
    ...target,
    expectedRevision: revision,
    document: {
      ...emptyDataModel(),
      schemaVersion: 1,
      tables: { books: { datasetId: books, kind: "rows" } },
      measures: { books: { table: "books", value: { kind: "aggregate", agg: "count_rows" } } },
    },
  });
  await saveDataModelVersion(models(), owner, { ...target, publish: true });
  const [made] = await db
    .insert(page)
    .values({ workspaceId, name: "Lecturas", slug: `p-${uuidv7().slice(-12)}` })
    .returning({ id: page.id });
  if (!made) throw new Error("no page");
  reading = made.id;
});

const ask = (who: Actor, input: unknown, space = workspaceId) =>
  createDataRequest(deps(), who, space, newDataRequestInput.parse(input));
const missing = (note = "Faltan los préstamos") => ({ kind: "data", note });
const doubled = () => {
  const parsed = parseFormula("[books] * 2", { kind: "model" });
  if (!parsed.ok) throw new Error("the formula does not read");
  return { _double: { kind: "formula", label: "El doble", formula: parsed.formula } };
};
const proposal = () => ({
  kind: "measure",
  note: "",
  modelId: library,
  name: "_double",
  measures: doubled(),
  pageId: reading,
});
const code = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => null,
    (found: { code?: string; details?: { reason?: string } }) => found,
  );
  // Why the permission is missing does not matter here.
  if (error?.code === "forbidden") return "forbidden";
  return error?.details?.reason ?? error?.code ?? null;
};
const measures = async () => {
  const published = await publishedDataModel(db, { workspaceId, modelId: library });
  return Object.values(published?.model.measures ?? {}).map((one) => one.label ?? null);
};

describe("what whoever uses the data reaches", () => {
  it("is what is published, without the query it is made with", async () => {
    const names = async (who: Actor) =>
      (await listDatasets({ db }, who, workspaceId)).map((one) => one.name).sort();
    expect(await names(editor)).toEqual(["Libros", "Por publicar"]);
    expect(await names(ines)).toEqual(["Libros"]);
    expect((await listConnectionChoices({ db }, ines, workspaceId)).map((one) => one.name)).toEqual(
      ["Archivo"],
    );
    expect(
      JSON.stringify(await getDataset({ db }, ines, { workspaceId, datasetId: books })),
    ).not.toContain("secreto");
    const definition = await publishedDefinition({ db }, ines, { workspaceId, datasetId: books });
    expect(definition.columns.map((one) => one.name)).toEqual(["code", "title"]);
    expect(JSON.stringify(definition)).not.toContain("secreto");
    const hidden = { workspaceId, datasetId: drafted };
    expect(await code(getDataset({ db }, ines, hidden))).toBe("not_found");
    expect(await code(publishedDefinition({ db }, ines, hidden))).toBe("not_found");
  });

  it("does not include the models that are being written, nor anything for who reads pages", async () => {
    await createDataModel({ db }, owner, { workspaceId, name: "En obra" });
    const names = async (who: Actor) =>
      (await listDataModels({ db }, who, workspaceId)).map((one) => one.name).sort();
    expect(await names(editor)).toEqual(["Biblioteca", "En obra"]);
    expect(await names(ines)).toEqual(["Biblioteca"]);
    expect(await code(names(viewer))).toBe("forbidden");
    expect(await code(openDataModelDraft({ db }, ines, { workspaceId, modelId: library }))).toBe(
      "forbidden",
    );
  });

  it("of a model, its tables with what they publish", async () => {
    const published = await publishedDataModel(db, { workspaceId, modelId: library });
    if (published === null) throw new Error("nothing published");
    const tables = (who: Actor) => datasetsOfModel({ db }, who, workspaceId, published.model);
    expect(await tables(ines)).toMatchObject([{ id: books, name: "Libros" }]);
    expect(await tables(viewer)).toEqual([]);
  });

  it("of a model, the version that is published and no other", async () => {
    const target = { workspaceId, modelId: library };
    const before = await publishedDataModel(db, target);
    if (before === null) throw new Error("nothing published");
    const read = (who: Actor, versionId: string) =>
      getDataModelVersion({ db }, who, { ...target, versionId });
    expect((await read(ines, before.versionId)).document.measures).toHaveProperty("books");

    const { revision, document } = await openDataModelDraft({ db }, owner, target);
    await saveDataModelDraft({ db }, owner, {
      ...target,
      expectedRevision: revision,
      document: {
        ...document,
        schemaVersion: 2,
        measures: {
          ...document.measures,
          more: { table: "books", value: { kind: "aggregate", agg: "max", column: "code" } },
        },
      },
    });
    const kept = await saveDataModelVersion(models(), owner, { ...target, publish: false });
    expect((await read(editor, kept.version.id)).document.measures).toHaveProperty("more");
    expect(await code(read(ines, kept.version.id))).toBe("not_found");
    expect(await code(read(viewer, before.versionId))).toBe("forbidden");
  });
});

describe("asking", () => {
  it("says what it is about with its name, and is seen by whoever asks and by who decides", async () => {
    const made = await ask(ines, {
      kind: "change",
      note: "  Falta el autor  ",
      about: { kind: "dataset", id: books, part: "title" },
      pageId: reading,
    });
    expect(made).toMatchObject({
      kind: "change",
      state: "open",
      note: "Falta el autor",
      askedBy: "Inés",
      own: true,
      about: { kind: "dataset", id: books },
      subject: "Libros",
      part: "title",
      partLabel: "Título",
      page: { id: reading, name: "Lecturas" },
    });
    await ask(juan, missing());
    const notes = async (who: Actor) =>
      (await listDataRequests({ db }, who, workspaceId)).map((one) => [one.note, one.own]);
    expect(await notes(ines)).toEqual([["Falta el autor", true]]);
    expect(await notes(juan)).toEqual([["Faltan los préstamos", true]]);
    expect(await notes(editor)).toEqual([
      ["Faltan los préstamos", false],
      ["Falta el autor", false],
    ]);
    expect(await code(listDataRequests({ db }, viewer, workspaceId))).toBe("forbidden");
  });

  it("is only about what that person can see", async () => {
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
    const outsider = await person("page_editor", "Fuera", other);
    const about = (kind: string, id: string, part?: string) => ({
      kind: "change",
      note: "x",
      about: { kind, id, ...(part === undefined ? {} : { part }) },
    });
    expect(await code(ask(ines, about("dataset", drafted)))).toBe("not_found");
    expect(await code(ask(ines, about("dataset", books, "nothing")))).toBe("unknown_target");
    expect(await code(ask(ines, about("model", library, "toString")))).toBe("unknown_target");
    expect(await code(ask(outsider, about("dataset", books), other))).toBe("not_found");
    expect(await code(ask(outsider, missing()))).toBe("forbidden");
    expect(await code(ask(viewer, missing()))).toBe("forbidden");
    expect(await listDataRequests({ db }, owner, workspaceId)).toEqual([]);
  });

  it("keeps how it was called when what it is about is deleted", async () => {
    await ask(ines, {
      kind: "change",
      note: "x",
      about: { kind: "model", id: library, part: "books" },
    });
    await db.delete(page).where(eq(page.id, reading));
    const { dataModel } = await import("@mixto/db");
    await db.delete(dataModel).where(eq(dataModel.id, library));
    expect(await listDataRequests({ db }, owner, workspaceId)).toMatchObject([
      { about: null, subject: "Biblioteca", partLabel: "books" },
    ]);
  });

  it("has a limit for each person, which goes down when they are answered", async () => {
    await db.insert(dataRequest).values(
      Array.from({ length: DATA_REQUESTS_OPEN_MAX }, () => ({
        workspaceId,
        askedBy: ines.userId,
        kind: "data" as const,
        note: "otra",
      })),
    );
    expect(await code(ask(ines, missing()))).toBe("too_many_requests");
    expect(await code(ask(juan, missing()))).toBeNull();
    const [first] = await listDataRequests({ db }, ines, workspaceId);
    if (!first) throw new Error("none");
    await withdrawDataRequest({ db }, ines, { workspaceId, requestId: first.id });
    expect(await code(ask(ines, missing()))).toBeNull();
  });
});

describe("answering", () => {
  it("is of whoever changes the data, once, and whoever asked reads it", async () => {
    const { id: requestId } = await ask(ines, missing());
    const target = { workspaceId, requestId };
    const no = { state: "declined" as const, answer: "Ya vienen en Libros" };
    expect(await code(decideDataRequest(deps(), ines, target, no))).toBe("forbidden");
    await decideDataRequest(deps(), editor, target, no);
    expect(await listDataRequests({ db }, ines, workspaceId)).toMatchObject([
      { state: "declined", answer: "Ya vienen en Libros", decidedBy: "Elsa" },
    ]);
    expect(await code(decideDataRequest(deps(), owner, target, { state: "done" }))).toBe(
      "request_closed",
    );
    expect(await code(withdrawDataRequest({ db }, ines, target))).toBe("request_closed");
  });

  it("leaves written who asked, who answered and who took it back", async () => {
    const answered = await ask(ines, proposal());
    await decideDataRequest(
      deps(),
      editor,
      { workspaceId, requestId: answered.id },
      {
        state: "declined",
        answer: null,
      },
    );
    const gone = await ask(juan, missing());
    await withdrawDataRequest({ db }, juan, { workspaceId, requestId: gone.id });
    const written = await db
      .select({ action: auditLog.action, who: auditLog.actorId, what: auditLog.entityId })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.entityType, "data_request")))
      .orderBy(auditLog.at, auditLog.id);
    expect(written).toEqual([
      { action: "data_request.created", who: ines.userId, what: answered.id },
      { action: "data_request.answered", who: editor.userId, what: answered.id },
      { action: "data_request.created", who: juan.userId, what: gone.id },
      { action: "data_request.withdrawn", who: juan.userId, what: gone.id },
    ]);
  });

  it("nobody takes back what another one asked for", async () => {
    const target = { workspaceId, requestId: (await ask(ines, missing())).id };
    expect(await code(withdrawDataRequest({ db }, juan, target))).toBe("not_found");
    expect(await code(withdrawDataRequest({ db }, owner, target))).toBe("not_found");
    await withdrawDataRequest({ db }, ines, target);
    expect(await listDataRequests({ db }, owner, workspaceId)).toEqual([]);
  });

  it("does not reach the requests of another workspace", async () => {
    const { id: requestId } = await ask(ines, missing());
    const other = await insertWorkspace(db, `ws-${uuidv7().slice(-10)}`, "XTS");
    const boss = await person(OWNER_ROLE, "Otra", other);
    expect(
      await code(
        decideDataRequest(deps(), boss, { workspaceId: other, requestId }, { state: "done" }),
      ),
    ).toBe("not_found");
    expect(await listDataRequests({ db }, boss, other)).toEqual([]);
  });
});

describe("a measure that is proposed", () => {
  it("goes in its model when it is accepted, and its request is closed with it", async () => {
    const made = await ask(ines, proposal());
    expect(made).toMatchObject({ kind: "measure", subject: "Biblioteca", partLabel: "El doble" });
    const target = { workspaceId, requestId: made.id };
    await decideDataRequest(deps(), editor, target, { state: "done", add: true });
    expect(await measures()).toEqual([null, "El doble"]);
    expect(await listDataRequests({ db }, ines, workspaceId)).toMatchObject([{ state: "done" }]);
  });

  it("is read by the names people see, also the others of the page that go with it", async () => {
    const formula = (text: string) => {
      const parsed = parseFormula(text, { kind: "model" });
      if (!parsed.ok) throw new Error("the formula does not read");
      return parsed.formula;
    };
    const { formula: read } = await ask(ines, {
      ...proposal(),
      measures: {
        _double: {
          kind: "formula",
          label: "El doble",
          formula: formula("[_codes] * COUNTUNIQUE([books].[title])"),
        },
        _codes: { kind: "formula", label: "Códigos", formula: formula("SUM([books].[code])") },
      },
    });
    expect(read).toBe("[Códigos] * COUNTUNIQUE([Título])");
    expect((await ask(ines, missing())).formula).toBeNull();
  });

  it("is added once even if two accept it at the same time", async () => {
    const target = { workspaceId, requestId: (await ask(ines, proposal())).id };
    const both = await Promise.all(
      [editor, owner].map((who) =>
        code(decideDataRequest(deps(), who, target, { state: "done", add: true })),
      ),
    );
    expect(both.filter((one) => one === null)).toHaveLength(1);
    expect(await measures()).toEqual([null, "El doble"]);
  });

  it("is not added when it is declined, nor left half done if the model does not take it", async () => {
    const no = { workspaceId, requestId: (await ask(ines, proposal())).id };
    await decideDataRequest(deps(), editor, no, { state: "declined" });
    expect(await measures()).toEqual([null]);

    const parsed = parseFormula("[gone] * 2", { kind: "model" });
    if (!parsed.ok) throw new Error("the formula does not read");
    const wrong = {
      ...proposal(),
      name: "_bad",
      measures: { _bad: { kind: "formula", label: "Mala", formula: parsed.formula } },
    };
    const bad = { workspaceId, requestId: (await ask(ines, wrong)).id };
    expect(
      await code(decideDataRequest(deps(), editor, bad, { state: "done", add: true })),
    ).not.toBeNull();
    expect(await measures()).toEqual([null]);
    const [open] = await listDataRequests({ db }, editor, workspaceId);
    expect(open).toMatchObject({ id: bad.requestId, state: "open" });
  });
});
