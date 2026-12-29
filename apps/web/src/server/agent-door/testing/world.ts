/**
 * A test workspace with the real database for the discovery tools (ADR 0268): two workspaces with
 * their connections, datasets and pages, all made up. It is used by the contract suite of each tool
 * and the permission matrix.
 */
import { randomBytes } from "node:crypto";
import { type ConnectorRegistry, createConnectorRegistry } from "@mixto/connectors";
import {
  createMemorySqlConnector,
  createSampleSource,
  createTestContext,
  SAMPLE_ADDRESS,
  SAMPLE_HOST,
} from "@mixto/connectors/testing";
import {
  type Actor,
  createLogger,
  createSecretBox,
  datasetDefinitionDocument,
  plainColumn,
  secretKeyringFrom,
  uuidv7,
} from "@mixto/core";
import {
  connection,
  type Database,
  dataset,
  datasetDraft,
  datasetVersion,
  page,
  pageVersion,
  workspace,
} from "@mixto/db";
import { createTestDatabase, type TestDatabase } from "@mixto/db/testing";
import type { ToolHarness, ToolMarks, ToolSnapshot, ToolWorld } from "@mixto/tools";
import { mockRegistry } from "@mixto/widgets/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll } from "vitest";
import { fingerprintKey, type QueryRunDeps } from "../../query-run";
import { STORED_SECRETS_PURPOSE } from "../../secrets";
import { addMember, insertUser, insertWorkspace } from "../../test-helpers";
import type { AgentToolServices } from "../services";

export const MARKS = {
  space: "Huerto turquesa",
  connection: "Bodega violeta",
  dataset: "Cosechas almendra",
  page: "Panel ciruela",
  /** A value the dataset query names: it is data, and none of these shows it. */
  value: "variedad-tamarindo",
  /** What whoever administers connections sees and an agent does not. */
  host: "servidor-quebrado.ejemplo.test",
  /** Another person's draft: nobody else sees it. */
  otherDraft: "borrador-reservado",
  far: "Cuaderno lejano",
} as const;

export const TOOL_MARKS: ToolMarks = {
  structure: [MARKS.space, MARKS.connection, MARKS.dataset, MARKS.page],
  data: [MARKS.value],
  masked: [MARKS.host],
  hidden: [MARKS.otherDraft],
  elsewhere: [MARKS.far],
};

export interface SpaceIds {
  readonly workspaceId: string;
  readonly connectionId: string;
  /** Published. */
  readonly datasetId: string;
  readonly unpublishedDatasetId: string;
  /** Published, with a later unpublished version. */
  readonly pageId: string;
  /** Unpublished. */
  readonly draftPageId: string;
}

export interface Space {
  readonly ids: SpaceIds;
  /** A person with that role, new in the workspace. */
  person(role: string): Promise<Actor>;
}

const connector = createMemorySqlConnector([createSampleSource()]);

export function agentServices(db: Database): AgentToolServices {
  const connectors = createConnectorRegistry();
  connectors.register(connector);
  return {
    db,
    logger: createLogger({ level: "error", sink: () => {} }),
    widgets: mockRegistry(),
    connectors,
    query: queryDeps(db, connectors),
  };
}

/** One key per test file: what one set of services encrypts another opens. */
const BOX = createSecretBox({
  keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`),
  purpose: STORED_SECRETS_PURPOSE,
});

/** The query engine over the fake source, with small caps and without cache. */
export function queryDeps(db: Database, registry: ConnectorRegistry): QueryRunDeps {
  return {
    db,
    box: BOX,
    registry,
    network: createTestContext({ hosts: { [SAMPLE_HOST]: SAMPLE_ADDRESS } }).network,
    logger: createLogger({ level: "error", sink: () => {} }),
    limits: {
      maxRows: 1000,
      timeoutMs: 20_000,
      maxResultBytes: 1024 * 1024,
      maxBytesRead: 10 ** 9,
    },
    concurrency: { maxConcurrent: 4, maxWaiting: 8, maxWaitMs: 2000 },
    fingerprintKey: fingerprintKey("un secreto de prueba con largo suficiente"),
    agentOutput: "rows",
  };
}

export const emptyPage = (title: string) => ({
  schemaVersion: 2,
  title,
  datasets: {},
  models: {},
  variables: {},
  widgets: [],
});

const definition = (label: string, parameters: readonly object[] = []) => ({
  schemaVersion: datasetDefinitionDocument.currentVersion,
  parameters,
  columns: [{ ...plainColumn("kilos", "decimal"), label }, plainColumn("parcela", "text")],
  references: [],
  summaryOf: null,
});

/** One the page has to deliver, and one that already brings a value: that value is data. */
const PARAMETERS = [
  {
    name: "cosecha",
    label: "Cosecha",
    required: true,
    type: "choice",
    options: [
      { value: "temprana", label: "Temprana" },
      { value: "tardia", label: null },
    ],
    default: null,
  },
  {
    name: "sector",
    label: null,
    required: true,
    type: "text",
    default: MARKS.value,
    validation: { minLength: null, maxLength: null },
  },
];

async function addDataset(
  db: Database,
  where: { workspaceId: string; connectionId: string; authorId: string },
  name: string,
  published: boolean,
): Promise<string> {
  const { workspaceId, connectionId, authorId } = where;
  const [row] = await db
    .insert(dataset)
    .values({ workspaceId, connectionId, name, createdBy: authorId })
    .returning({ id: dataset.id });
  if (!row) throw new Error("the dataset was not saved");
  if (!published) return row.id;
  const queryText = `select kilos, parcela from cosecha where variedad = '${MARKS.value}'`;
  const saved = { workspaceId, datasetId: row.id, queryText, authorId };
  const [version] = await db
    .insert(datasetVersion)
    .values({ ...saved, number: 1, definition: definition("Kilos cosechados", PARAMETERS) })
    .returning({ id: datasetVersion.id });
  if (!version) throw new Error("the version was not saved");
  // A later version nobody published: it is not the one a page uses.
  await db
    .insert(datasetVersion)
    .values({ ...saved, number: 2, definition: definition("Kilos sin publicar") });
  await db.update(dataset).set({ publishedVersionId: version.id }).where(eq(dataset.id, row.id));
  return row.id;
}

async function addPage(
  db: Database,
  where: { workspaceId: string; authorId: string },
  name: string,
  titles: { published: string | null; latest?: string },
): Promise<string> {
  const { workspaceId, authorId } = where;
  const [row] = await db
    .insert(page)
    .values({ workspaceId, name, slug: `p-${uuidv7().slice(-12)}`, createdBy: authorId })
    .returning({ id: page.id });
  if (!row) throw new Error("the page was not saved");
  const titled = [titles.published ?? name, ...(titles.latest ? [titles.latest] : [])];
  for (const [index, title] of titled.entries()) {
    const [version] = await db
      .insert(pageVersion)
      .values({
        workspaceId,
        pageId: row.id,
        number: index + 1,
        schemaVersion: 2,
        document: emptyPage(title),
        datasetIds: [],
        authorId,
      })
      .returning({ id: pageVersion.id });
    if (!version) throw new Error("the page version was not saved");
    if (index === 0 && titles.published !== null) {
      await db.update(page).set({ publishedVersionId: version.id }).where(eq(page.id, row.id));
    }
  }
  return row.id;
}

/** A complete workspace. `names` puts the texts later searched for in the responses. */
export async function seedSpace(
  db: Database,
  names: { space: string; connection: string; dataset: string; page: string },
  currency: string,
): Promise<Space> {
  const workspaceId = await insertWorkspace(db, `e-${uuidv7().slice(-12)}`, currency);
  await db.update(workspace).set({ name: names.space }).where(eq(workspace.id, workspaceId));
  const person = async (role: string) => {
    const user = await insertUser(db, `${role}-${uuidv7()}@ejemplo.test`, role);
    return addMember(db, workspaceId, user.id, role);
  };
  const author = await person("owner");
  const [source] = await db
    .insert(connection)
    .values({
      workspaceId,
      name: names.connection,
      connectorId: connector.manifest.id,
      settingsVersion: 1,
      config: { host: MARKS.host },
    })
    .returning({ id: connection.id });
  if (!source) throw new Error("the connection was not saved");
  await db.insert(connection).values({
    workspaceId,
    name: `${names.connection} 2`,
    connectorId: "not-installed",
    settingsVersion: 1,
    config: {},
  });
  const where = { workspaceId, connectionId: source.id, authorId: author.userId };
  const datasetId = await addDataset(db, where, names.dataset, true);
  const unpublishedDatasetId = await addDataset(db, where, `${names.dataset} nuevas`, false);
  await db.insert(datasetDraft).values({
    workspaceId,
    datasetId,
    userId: author.userId,
    queryText: `select '${MARKS.otherDraft}'`,
    definition: definition(MARKS.otherDraft),
    revision: 1,
  });
  const by = { workspaceId, authorId: author.userId };
  const pageId = await addPage(db, by, names.page, {
    published: names.page,
    latest: `${names.page} en cambios`,
  });
  const draftPageId = await addPage(db, by, `${names.page} sin publicar`, { published: null });
  return {
    ids: {
      workspaceId,
      connectionId: source.id,
      datasetId,
      unpublishedDatasetId,
      pageId,
      draftPageId,
    },
    person,
  };
}

export const OWN_NAMES = {
  space: MARKS.space,
  connection: MARKS.connection,
  dataset: MARKS.dataset,
  page: MARKS.page,
};
export const FAR_NAMES = {
  space: MARKS.far,
  connection: `${MARKS.far} fuente`,
  dataset: `${MARKS.far} datos`,
  page: `${MARKS.far} panel`,
};

/**
 * The tables where an agent can leave something: drafts. `page` is the record of a page created with
 * its first version or touched on saving another; `audit_log`, the note of that write. Of `page`
 * what says whether something was published or deleted counts like the rest (`PUBLICATION`), with
 * the record of those pages (name, address, folder, author): an agent never changes it. The record
 * of an unpublished page is watched in `draft-pages.test.ts`.
 */
const DRAFT_TABLES = new Set(["page_version", "dataset_draft", "page", "audit_log"]);
const PUBLICATION = sql`(to_jsonb(t) - 'updated_at')`;

/**
 * Everything saved: each row of each table, to see whether a tool moved something. `besides` are
 * the tables a read does write: the history of what was queried and the turns.
 */
export async function snapshot(
  db: Database,
  workspaceId: string,
  besides: ReadonlySet<string> = new Set(),
): Promise<ToolSnapshot> {
  const tables = await db.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
  );
  const drafts: string[] = [];
  const otherDrafts: string[] = [];
  const rest: string[] = [];
  for (const { name } of tables.rows) {
    if (besides.has(name)) continue;
    const rows = await db.execute<{ own: boolean; line: string }>(
      sql`select coalesce(to_jsonb(t) ->> 'workspace_id' = ${workspaceId}, false) as own, t::text as line from ${sql.identifier(name)} t order by 2`,
    );
    for (const { own, line } of rows.rows) {
      const into = !DRAFT_TABLES.has(name) ? rest : own ? drafts : otherDrafts;
      into.push(`${name} ${line}`);
    }
    if (name === "page") {
      const state = await db.execute<{ line: string }>(
        sql`select ${PUBLICATION}::text as line from page t where t.published_version_id is not null or t.deleted_at is not null order by 1`,
      );
      for (const { line } of state.rows) rest.push(`page-state ${line}`);
    }
  }
  return {
    drafts: drafts.join("\n"),
    otherDrafts: otherDrafts.join("\n"),
    rest: rest.join("\n"),
  };
}

export interface Examples {
  readonly good: ToolWorld<AgentToolServices>["good"];
  readonly bad: ToolWorld<AgentToolServices>["bad"];
}

/**
 * The contract suite harness. The person is an editor: they can edit queries and pages, and do not
 * administer connections. It is called outside the tests: it opens a database for its file and each
 * suite workspace is a new pair inside it.
 */
export function discoveryHarness(
  examples: (ids: { own: SpaceIds; far: SpaceIds }) => Examples,
): ToolHarness<AgentToolServices> {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.drop();
  });
  return {
    async world() {
      const own = await seedSpace(test.db, OWN_NAMES, "XTS");
      const far = await seedSpace(test.db, FAR_NAMES, "XXX");
      return {
        services: agentServices(test.db),
        person: await own.person("editor"),
        outsider: await far.person("editor"),
        ...examples({ own: own.ids, far: far.ids }),
        marks: TOOL_MARKS,
        held: null,
        snapshot: () => snapshot(test.db, own.ids.workspaceId),
        async close() {},
      };
    },
  };
}

/** The bad examples of a list searched by text. */
export const LONG_SEARCH: Examples["bad"] = {
  long: {
    input: { search: "x".repeat(101) },
    code: "validation_failed",
    reason: "invalid_input",
  },
};
