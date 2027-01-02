/**
 * No route returns a secret, because none ever gets to have it. It is checked by reading the code:
 * - only `connection-vault.ts` touches the secrets table;
 * - `connection-vault.ts` is imported only by server modules in the list
 *   below, never a route, a screen or an action;
 * - the connections service does not re-export what opens the secrets.
 *
 * What the service returns is covered by the leaked secret test (`connections.test.ts`). A task
 * that needs to open a connection (the catalog, the engine) is added to the list with its own test
 * that it does not return secrets.
 *
 * With the same reading it is checked that row and column data access has a single door (ADR 0032):
 * a single module runs queries against a source, and always does so with the access decision of
 * whoever asks. Below, in "una sola puerta".
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Those who can import what opens the secrets. */
const VAULT_IMPORTERS = [
  "server/catalog.ts",
  "server/connections.ts",
  "server/files.ts",
  "server/query-context.ts",
  "server/query-run.ts",
  "server/resource-load.ts",
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Removes comments so as not to confuse documentation with code. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const files = sourceFiles(SRC).map((file) => ({
  file: relative(SRC, file).split(sep).join("/"),
  text: withoutComments(readFileSync(file, "utf8")),
}));

const IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g;

function imports(text: string): string[] {
  return [...text.matchAll(IMPORT)].map((match) => match[1] ?? "");
}

describe("los secretos de una conexión no llegan a una ruta", () => {
  it("se leyó el código de la app", () => {
    expect(files.some((f) => f.file === "server/connection-vault.ts")).toBe(true);
    expect(files.some((f) => f.file.startsWith("app/"))).toBe(true);
  });

  it("solo el módulo de los secretos toca la tabla de secretos", () => {
    const touching = files
      .filter((f) => /\bconnectionSecret\b|\bconnection_secret\b/.test(f.text))
      .map((f) => f.file);
    expect(touching).toEqual(["server/connection-vault.ts"]);
  });

  it("al módulo de los secretos lo importan solo los de la lista, nunca una ruta", () => {
    const importers = files
      .filter((f) => imports(f.text).some((spec) => /(^|\/)connection-vault$/.test(spec)))
      .map((f) => f.file)
      .sort();
    expect(importers).toEqual(VAULT_IMPORTERS);
    for (const file of importers) expect(file.startsWith("app/")).toBe(false);
  });

  it("el servicio no vuelve a exportar lo que abre los secretos", () => {
    const service = files.find((f) => f.file === "server/connections.ts")?.text ?? "";
    const reexports = [
      ...service.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/g),
    ];
    for (const match of reexports) {
      if (!/connection-vault$/.test(match[3] ?? "")) continue;
      // Types only: a type opens nothing.
      expect(match[1], match[0]).toBe("type ");
    }
    expect(service).not.toMatch(/export\s+\*\s+from\s+["'][^"']*connection-vault["']/);
  });
});

/**
 * Those who call the engine. Each new surface that reads data (pages, exploration, agent, export,
 * sends, prewarming) is added here when it calls `runQuery` with the person's actor, and brings its
 * test that a person without access receives neither the row nor the column.
 */
const ENGINE_CALLERS = [
  "app/api/w/[slug]/queries/run/route.ts",
  // The rows of a dataset for an agent (ADR 0271), with the actor of whoever authorized it. Its row
  // and column test is `agent-door/leaks.test.ts`.
  "server/agent-tools/query_dataset/index.ts",
  // The rows of a table before bringing it (ADR 0391), with the actor of whoever brings it. Its row
  // and column test is `bring.test.ts`.
  "server/bring.ts",
  // How many rows say what is looked for in a table (ADR 0392), with the actor and the limits of
  // whoever looks for them. Its row and column test is `bring.test.ts`.
  "server/looks.ts",
  // The question to a data model (ADR 0246): it runs each statement of the model engine with the
  // actor of whoever asks, with each dataset's policy written inside. Its row and column test is
  // `model-query.test.ts`.
  "server/model-query.ts",
  // Prewarming (task 19): it runs `runQuery` with the actor of whoever turned it on, read again on
  // each run. Its test, that of the dataset with a policy, is `cache-operations.test.ts`.
  "server/prewarm.ts",
  // The period comparison (task 7 of F2, ADR 0162): it asks with `runQuery` and the actor of
  // whoever asks for the current, the other period and the own calendar. Its row and column test,
  // the full cache included, is `query-compare.test.ts`.
  "server/query-compare.ts",
  // The long query queue (task 11): it runs `runQuery` with the actor of whoever asked, read again
  // on running. Its test is `query-jobs-access.test.ts`.
  "server/query-jobs.ts",
  // The shape engine (task 6 of F2, ADR 0160): it runs `runQuery` with the actor of whoever asks
  // and applies the shapes over what it delivered to them. Its row and column test, the full cache
  // included, is `query-shape.test.ts`.
  "server/query-shape.ts",
];

/**
 * Those who call the shape engine's entry, `runShapedQuery` (ADR 0160). It runs `runQuery` with the
 * actor it receives, so calling it is reading data just as calling the engine: without this list, a
 * surface that goes through it (the page data route, task 8) would stay outside `ENGINE_CALLERS`
 * and its test. It is added here with its test that a person without access receives neither the
 * row nor the column (review of task 6).
 */
const SHAPED_CALLERS: string[] = [
  // What an agent receives from a dataset (ADR 0271): the tools ask here. Its row and column test is
  // `agent-door/leaks.test.ts`.
  "server/agent-data.ts",
  // What each column brings (ADR 0371): it is asked with the actor of whoever works with the table,
  // and what is kept is of what that person can see. Its row and column test is
  // `column-profile.test.ts`.
  "server/column-profile.ts",
  // How many rows of a table are found in another one (ADR 0391), with the actor of whoever joins
  // them: what is kept is of what that person can see. Its row and column test is `bring.test.ts`.
  "server/joins.ts",
  // The batch data route (task 8 of F2, ADR 0183): it joins the widgets by dataset and asks each
  // join with the actor of whoever looks. Its row and column test is `page-data.test.ts`.
  "server/page-data.ts",
];

/**
 * Those who call the question to a model, `askDataModel` (ADR 0246). Calling it is reading data just
 * as calling the engine. It is added here with its test that a person without access receives
 * neither the row nor the column.
 */
const MODEL_CALLERS = [
  // The same questions to the document that is being edited (ADR 0360): it is answered with the
  // access of whoever asks, and a table is not opened because the document says so. Its row and
  // column test is `model-query.test.ts`.
  "app/api/w/[slug]/models/[modelId]/preview/route.ts",
  // The model questions route, and the widgets of a page that ask. Its row and column test is
  // `model-query.test.ts`.
  "app/api/w/[slug]/models/[modelId]/query/route.ts",
  // The figures of what is published, kept for each person (ADR 0371). Its row and column test is
  // `column-profile.test.ts`.
  "server/model-figures.ts",
  "server/page-data.ts",
];

/**
 * Those who call the comparison's entry, `runComparedQuery` (ADR 0162). Calling it is reading data
 * just as calling the engine. The page data route (task 8) is added here with its test that a
 * person without access receives neither the row nor the column.
 */
const COMPARED_CALLERS: string[] = [
  // The data route of a page (ADR 0264). Its row and column test is the last of
  // `query-compare.test.ts`: whoever only sees the page.
  "server/page-data.ts",
];

/**
 * Those who read a cursor in the app. A query's rows are read by the engine (`executeQuery`, of
 * `@mixto/query`), which is where the door is. A module that has to read a cursor on its own is
 * added here, with its test that it delivers nobody a row without the access decision.
 * `server/files.ts` reads the uploaded file (`session.read`) to show its preview and to copy it to
 * the materialization store; both steps first ask for full access (ADR 0040).
 * `server/resource-load.ts` does the same with a resource of a connector that is not SQL (the API,
 * ADR 0091): preview and copy (load and refresh), with the same full access first.
 * `lib/in-turns.ts` reads none: it does a piece of work of the screen bit by bit, in the browser, over the rows
 * that had already been delivered.
 */
const CURSOR_READERS: string[] = ["lib/in-turns.ts", "server/files.ts", "server/resource-load.ts"];

/** The data access tables, as they are named in the code and in SQL. */
const ACCESS_TABLES =
  /\b(userAttribute|userAttributeValue|datasetRowPolicy|datasetColumnClass)\b|\b(user_attribute|user_attribute_value|dataset_row_policy|dataset_column_class)\b/;

describe("el acceso a datos tiene una sola puerta", () => {
  const using = (pattern: RegExp) =>
    files
      .filter((f) => pattern.test(f.text))
      .map((f) => f.file)
      .sort();

  it("solo el motor ejecuta consultas contra una fuente", () => {
    expect(using(/\bexecuteQuery\s*\(/)).toEqual(["server/query-run.ts"]);
    // Opening a session belongs to the vault; outside it only those on its list ask.
    // `server/catalog.ts` only uses `session.introspect` (the source structure) and reads no rows;
    // the check below keeps it that way.
    const openers = using(/\bopenConnectionSession\s*\(/);
    expect(openers).toEqual([
      "server/catalog.ts",
      "server/connection-vault.ts",
      "server/files.ts",
      "server/query-run.ts",
      "server/resource-load.ts",
    ]);
    // Nobody in the app calls directly the methods of a session that deliver rows...
    expect(using(/\bsession\s*\.\s*(execute|start|collect)\s*\(/)).toEqual([]);
    // ...except `server/files.ts`, which reads the uploaded file to copy it to the materialization
    // store (task 17, ADR 0040). It opens the file in two places, the preview (returns rows) and
    // the load (copies them to a table and says on which row it fails), and both demand first
    // seeing everything in the store (`assertFullConnectionAccess`); what is queried afterwards
    // goes through the engine, with its access decision.
    expect(using(/\bsession\s*\.\s*read\s*\(/)).toEqual([
      "server/files.ts",
      "server/resource-load.ts",
    ]);
    const loader = files.find((f) => f.file === "server/files.ts")?.text ?? "";
    const opens = [...loader.matchAll(/(?<!function )\bopenSource\(/g)].map((m) => m.index);
    expect(opens).toHaveLength(2);
    for (const at of opens) {
      // From where the function that opens the file starts to where it opens it.
      const before = loader.slice(loader.lastIndexOf("\nexport async function ", at), at);
      expect(before).toMatch(/^\nexport async function (previewUpload|loadUpload)\b/);
      expect(before).toMatch(/await assertFullConnectionAccess\(/);
    }
    // `server/resource-load.ts` reads a resource in the same three steps (ADR 0091): the preview
    // opens the source, and load and refresh open it through `copyResource`, which is not exported.
    // Each one first asks to see everything in the store.
    const resources = files.find((f) => f.file === "server/resource-load.ts")?.text ?? "";
    expect(resources).not.toMatch(/export\s+(async\s+)?function\s+copyResource\b/);
    const enclosing = (text: string, at: number) => {
      const found = [...text.slice(0, at).matchAll(/\n(?:export\s+)?async function (\w+)/g)].pop();
      return { name: found?.[1] ?? "", from: found?.index ?? 0 };
    };
    const callsOf = (name: string) =>
      [...resources.matchAll(new RegExp(`(?<!function )\\b${name}\\(`, "g"))].map((m) => m.index);
    const guarded = (calls: number[], allowed: string[]) => {
      expect(calls.length).toBeGreaterThan(0);
      for (const at of calls) {
        const { name, from } = enclosing(resources, at);
        expect(allowed).toContain(name);
        // `copyResource` does not ask: those who call it do, which the second `guarded` checks.
        if (name !== "copyResource") {
          expect(resources.slice(from, at)).toMatch(/await assertFullConnectionAccess\(/);
        }
      }
    };
    guarded(callsOf("openSource"), ["previewResource", "copyResource"]);
    guarded(callsOf("copyResource"), ["loadResource", "refreshResource"]);
    expect(callsOf("openSource").map((at) => enclosing(resources, at).name)).toContain(
      "previewResource",
    );
    // Not with the loose method either. Nobody pulls `execute` and `read` out of a session, or
    // calls them through `.call`, `.apply` or `.bind`: the exception below does not cover them
    // (review).
    expect(using(/\b(execute|read)\s*\.\s*(call|apply|bind)\s*\(/)).toEqual([]);
    expect(using(/\{[^{}]*\b(execute|read)\b[^{}]*\}\s*=\s*(await\s+)?session\b/)).toEqual([]);
    // Except whoever drives a source that launches jobs (the queue, task 11): it launches with
    // `start` and builds with `collect` the session the engine reads later. It does not execute:
    // `QueryDriver` returns a session, not rows, and `executeQuery` does not appear in that file
    // (above).
    expect(using(/\b(start|collect)\s*\.\s*(call|apply|bind)\s*\(/)).toEqual([
      "server/query-jobs.ts",
    ]);
    // And only those on its list read a cursor. `NextResponse.next()` is another thing.
    const readingCursors = files
      .filter((f) => /\.\s*next\s*\(/.test(f.text.replace(/\bNextResponse\s*\.\s*next\s*\(/g, "")))
      .map((f) => f.file)
      .sort();
    expect(readingCursors).toEqual(CURSOR_READERS);
  });

  it("la cola no ejecuta: lo que recoge de la fuente se lo entrega al motor", () => {
    const queue = files.find((f) => f.file === "server/query-jobs.ts")?.text ?? "";
    // `collect` appears three times and no more: on pulling it from the session, on checking that
    // the source has it, and as the `execute` of the session the engine receives. That way the
    // cursor it returns is only read by `executeQuery`, with the access decision of whoever asked.
    expect(queue.match(/\bcollect\b/g)).toHaveLength(3);
    expect(queue).toMatch(
      /execute:\s*\(request,\s*callOptions\)\s*=>\s*collect\.call\(session,\s*current,\s*\{\s*limits:\s*request\.limits\s*\},\s*callOptions\)/,
    );
    // `start` launches the job and returns a receipt, not rows: a single call.
    expect(queue.match(/\bstart\s*\.\s*call\s*\(/g)).toHaveLength(1);
  });

  it("el motor ejecuta en un solo lugar, con la decisión de acceso de quien pide", () => {
    const engine = files.find((f) => f.file === "server/query-run.ts")?.text ?? "";
    const calls = [...engine.matchAll(/\bexecuteQuery\s*\(\s*\{([^}]*)\}/g)];
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toMatch(/\baccess\b/);
    // The decision comes from the dataset policy; if not, seeing the whole connection is demanded.
    expect(engine).toMatch(/\bdatasetAccessDecision\s*\(/);
    expect(engine).toMatch(/\bassertFullConnectionAccess\s*\(/);
  });

  it("al motor lo llaman solo las superficies de la lista", () => {
    const callers = using(/\brunQuery\s*\(/).filter((file) => file !== "server/query-run.ts");
    expect(callers).toEqual(ENGINE_CALLERS);
  });

  it("lo que se lee para un agente se pide como agente (ADR 0271)", () => {
    // Without saying so, the engine takes it for the person: it does not look at the connection
    // level and delivers the sensitive columns they see.
    const forAgents = files.filter((f) => /^server\/agent-(tools|door|data)\b/.test(f.file));
    const asked = forAgents.flatMap(({ file, text }) =>
      [...text.matchAll(/\brun(?:Query|ShapedQuery)\s*\(/g)].map((match) => ({
        file,
        asAgent: /\borigin:\s*"agent"|\bagent:\s*\{/.test(
          text.slice(match.index).split(");")[0] ?? "",
        ),
      })),
    );
    expect(asked).toEqual([
      { file: "server/agent-data.ts", asAgent: true },
      { file: "server/agent-tools/query_dataset/index.ts", asAgent: true },
    ]);
  });

  it("a la pregunta de un modelo la llaman solo las superficies de su lista", () => {
    const callers = using(/\baskDataModel\s*\(/).filter((file) => file !== "server/model-query.ts");
    expect(callers).toEqual(MODEL_CALLERS);
  });

  it("a la entrada del motor de forma la llaman solo las superficies de su lista", () => {
    const callers = using(/\brunShapedQuery\s*\(/).filter(
      (file) => file !== "server/query-shape.ts",
    );
    expect(callers).toEqual(SHAPED_CALLERS);
    // The shape engine works over the rows it receives. In the app only the shapes thread calls it
    // (ADR 0175), which receives from `runShapedQuery` and from the comparison entry what these
    // asked of `runQuery` with the actor of whoever asks. `page-shape-check.ts` (ADR 0177) runs it
    // on publishing over the columns of a dataset, without read rows: below it is checked that it
    // cannot ask for them.
    expect(using(/\bshapeResult\s*\(/)).toEqual([
      "server/page-shape-check.ts",
      "server/shape-worker.ts",
    ]);
    // That of `formula-context.ts` says what type each column is (ADR 0274): it is checked the
    // same.
    const allowed = {
      "server/page-shape-check.ts": [
        "./formula-context",
        "@mixto/core",
        "@mixto/core/formula",
        "@mixto/query",
      ],
      "server/formula-context.ts": ["@mixto/core", "@mixto/query"],
    };
    for (const [file, modules] of Object.entries(allowed)) {
      const review = files.find((f) => f.file === file)?.text ?? "";
      expect(imports(review).sort(), file).toEqual(modules);
      expect(review).not.toMatch(/\b(runQuery|runShapedQuery|runComparedQuery|executeQuery)\b/);
    }
  });

  it("al grupo de hilos de las formas lo usa solo la entrada de formas", () => {
    // The group applies shapes over the rows it receives, whoever's they are: if another surface
    // called it with rows of its own, it would skip the door of `runQuery` (ADR 0175). The pages
    // receive it (`page-api.ts`) only for the check on publishing, which carries no rows (ADR
    // 0177): in `PageDeps` the type lets them see `review` and nothing else. The comparison entry
    // delivers to it what it asked of `runQuery` (ADR 0264).
    expect(using(/\bshapeRunner\s*\(|\bnew ShapeRunner\s*\(/)).toEqual([
      // Only tests: it starts the already compiled group (ADR 0263) and passes it to
      // `runShapedQuery`.
      "server/agent-door/testing/data-world.ts",
      "server/page-api.ts",
      "server/query-compare.ts",
      "server/query-shape.ts",
      "server/shape-runner.ts",
    ]);
    const pages = files.find((f) => f.file === "server/pages.ts")?.text ?? "";
    expect(pages).toContain('reviewer: Pick<ShapeRunner, "review">;');
  });

  it("a la entrada de la comparación la llaman solo las superficies de su lista", () => {
    const callers = using(/\brunComparedQuery\s*\(/).filter(
      (file) => file !== "server/query-compare.ts",
    );
    expect(callers).toEqual(COMPARED_CALLERS);
    // Aligning two results is working over already read rows: in the app, only in the shapes thread,
    // with what the comparison entry delivered to it. The check on publishing runs `compareMeasure`
    // and `comparePeriod` without rows (ADR 0177): the test of the shape engine entry, above, checks
    // that that file cannot ask for them.
    expect(using(/\bcompareMeasure\s*\(/)).toEqual([
      "server/page-shape-check.ts",
      "server/shape-compare.ts",
    ]);
    expect(using(/\bcomparePeriod\s*\(/)).toEqual([
      "server/page-shape-check.ts",
      "server/shape-compare.ts",
    ]);
    expect(using(/\bcomparerOf\s*\(/)).toEqual([
      "server/shape-compare.ts",
      "server/shape-worker.ts",
    ]);
  });

  it("solo el servicio de acceso a datos toca sus tablas", () => {
    expect(using(ACCESS_TABLES)).toEqual(["server/data-access.ts"]);
  });
});

/**
 * Those who load a table to the store. A load says what it expects of the row of that name: that it
 * is new (`onlyNew`) or which one it replaces (`replaces`). Without saying so, `materialize` takes
 * whatever is there: loading with the name of a table that already exists would take it without
 * warning, with its origin (review of task 28, ADR 0091). Whoever adds another load is added here,
 * passing what `loadTargetOf` resolves or the row it read.
 */
const LOADERS = ["server/files.ts", "server/resource-load.ts"];

describe("una carga no reemplaza una tabla por coincidir en el nombre", () => {
  it("solo cargan los de la lista, y cada carga dice qué espera de la tabla", () => {
    const loaders = files
      .filter((f) => /(?<![\w.])materialize\s*\(/.test(f.text))
      .map((f) => f.file);
    expect(loaders).toEqual(LOADERS);
    for (const file of LOADERS) {
      const text = files.find((f) => f.file === file)?.text ?? "";
      const calls = [...text.matchAll(/(?<![\w.])materialize\s*\(/g)].map((m) => m.index);
      expect(calls.length, file).toBeGreaterThan(0);
      for (const at of calls) {
        // The call arguments: up to the close of the object it receives.
        const args = text.slice(at, text.indexOf("\n    });", at));
        expect(args, file).toMatch(/\.\.\.(input\.)?claim\b/);
      }
      // And what is passed comes from the checked request or from the row read, not from a fixed
      // value.
      expect(text, file).toMatch(/\bloadTargetOf\s*\(/);
    }
    // The refresh also says which load it read: its options came from the row.
    const resources = files.find((f) => f.file === "server/resource-load.ts")?.text ?? "";
    expect(resources).toMatch(
      /claim:\s*\{\s*replaces:\s*\{\s*id:\s*row\.id,\s*loadId:\s*row\.loadId\s*\}\s*\}/,
    );
  });
});
