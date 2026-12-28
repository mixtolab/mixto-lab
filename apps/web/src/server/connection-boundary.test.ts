/**
 * Ninguna ruta devuelve un secreto, porque ninguna llega a tenerlo. Se comprueba leyendo el
 * código:
 * - solo `connection-vault.ts` toca la tabla de secretos;
 * - a `connection-vault.ts` lo importan solo módulos del servidor que están en la lista de
 *   abajo, nunca una ruta, una pantalla ni una acción;
 * - el servicio de conexiones no vuelve a exportar lo que abre los secretos.
 *
 * Lo que el servicio devuelve lo cubre la prueba del secreto filtrado (`connections.test.ts`).
 * Una tarea que necesite abrir una conexión (el catálogo, el motor) se suma a la lista con su
 * propia prueba de que no devuelve secretos.
 *
 * Con la misma lectura se comprueba que el acceso a datos por fila y columna tiene una sola
 * puerta (ADR 0032): un solo módulo ejecuta consultas contra una fuente, y lo hace siempre con
 * la decisión de acceso de quien pide. Abajo, en "una sola puerta".
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Quienes pueden importar lo que abre los secretos. */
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

/** Quita comentarios para no confundir la documentación con código. */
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
      // Solo tipos: un tipo no abre nada.
      expect(match[1], match[0]).toBe("type ");
    }
    expect(service).not.toMatch(/export\s+\*\s+from\s+["'][^"']*connection-vault["']/);
  });
});

/**
 * Quienes llaman al motor. Cada superficie nueva que lee datos (páginas, exploración, agente,
 * exportación, envíos, precalentado) se suma aquí cuando llama a `runQuery` con el actor de la
 * persona, y trae su prueba de que una persona sin acceso no recibe la fila ni la columna.
 */
const ENGINE_CALLERS = [
  "app/api/w/[slug]/queries/run/route.ts",
  // Las filas de un dataset para un agente (ADR 0271), con el actor de quien lo autorizó. Su prueba de
  // filas y columnas es `agent-door/leaks.test.ts`.
  "server/agent-tools/query_dataset/index.ts",
  // La pregunta a un modelo de datos (ADR 0246): corre cada sentencia del motor del modelo con el
  // actor de quien pregunta, con la política de cada dataset escrita dentro. Su prueba de filas y
  // columnas es `model-query.test.ts`.
  "server/model-query.ts",
  // El precalentado (tarea 19): corre `runQuery` con el actor de quien lo encendió, vuelto a leer
  // en cada corrida. Su prueba, la del dataset con política, es `cache-operations.test.ts`.
  "server/prewarm.ts",
  // La comparación de período (tarea 7 de F2, ADR 0162): pide con `runQuery` y el actor de quien
  // pide lo actual, el otro período y el calendario propio. Su prueba de filas y columnas, la
  // caché llena incluida, es `query-compare.test.ts`.
  "server/query-compare.ts",
  // La cola de consultas largas (tarea 11): corre `runQuery` con el actor de quien pidió, vuelto
  // a leer al ejecutar. Su prueba es `query-jobs-access.test.ts`.
  "server/query-jobs.ts",
  // El motor de forma (tarea 6 de F2, ADR 0160): corre `runQuery` con el actor de quien pide y
  // aplica las formas sobre lo que le entregó. Su prueba de filas y columnas, la caché llena
  // incluida, es `query-shape.test.ts`.
  "server/query-shape.ts",
];

/**
 * Quienes llaman a la entrada del motor de forma, `runShapedQuery` (ADR 0160). Corre `runQuery`
 * con el actor que recibe, así que llamarla es leer datos igual que llamar al motor: sin esta
 * lista, una superficie que pase por ella (la ruta de datos de la página, tarea 8) quedaría fuera
 * de `ENGINE_CALLERS` y de su prueba. Se suma aquí con su prueba de que una persona sin acceso no
 * recibe la fila ni la columna (revisión de la tarea 6).
 */
const SHAPED_CALLERS: string[] = [
  // Lo que un agente recibe de un dataset (ADR 0271): las herramientas piden aquí. Su prueba de filas
  // y columnas es `agent-door/leaks.test.ts`.
  "server/agent-data.ts",
  // La ruta de datos en lote (tarea 8 de F2, ADR 0183): junta los widgets por dataset y pide cada
  // junta con el actor de quien mira. Su prueba de filas y columnas es `page-data.test.ts`.
  "server/page-data.ts",
];

/**
 * Quienes llaman a la pregunta de un modelo, `askDataModel` (ADR 0246). Llamarla es leer datos igual
 * que llamar al motor. Se suma aquí con su prueba de que una persona sin acceso no recibe la fila ni
 * la columna.
 */
const MODEL_CALLERS = [
  // La ruta de preguntas del modelo, y los widgets de una página que preguntan. Su prueba de filas y
  // columnas es `model-query.test.ts`.
  "app/api/w/[slug]/models/[modelId]/query/route.ts",
  "server/page-data.ts",
];

/**
 * Quienes llaman a la entrada de la comparación, `runComparedQuery` (ADR 0162). Llamarla es leer
 * datos igual que llamar al motor. La ruta de datos de la página (tarea 8) se suma aquí con su
 * prueba de que una persona sin acceso no recibe la fila ni la columna.
 */
const COMPARED_CALLERS: string[] = [
  // La ruta de datos de una página (ADR 0264). Su prueba de filas y columnas es la última de
  // `query-compare.test.ts`: quien solo ve la página.
  "server/page-data.ts",
];

/**
 * Quienes leen un cursor en la app. Las filas de una consulta las lee el motor (`executeQuery`,
 * de `@mixto/query`), que es donde está la puerta. Un módulo que tenga que leer un cursor por su
 * cuenta se suma aquí, con su prueba de que no le entrega a nadie una fila sin la decisión de
 * acceso. `server/files.ts` lee el archivo subido (`session.read`) para mostrar su vista previa y
 * para copiarlo al almacén de materialización; los dos pasos piden antes acceso completo (ADR 0040).
 * `server/resource-load.ts` hace lo mismo con un recurso de un conector que no es de SQL (la API,
 * ADR 0091): vista previa y copia (cargar y refrescar), con el mismo acceso completo antes.
 */
const CURSOR_READERS: string[] = ["server/files.ts", "server/resource-load.ts"];

/** Las tablas del acceso a datos, como se nombran en el código y en SQL. */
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
    // Abrir una sesión es de la bóveda; fuera de ella la piden solo los de su lista.
    // `server/catalog.ts` solo usa `session.introspect` (la estructura de la fuente) y no lee
    // filas; la comprobación de abajo lo mantiene así.
    const openers = using(/\bopenConnectionSession\s*\(/);
    expect(openers).toEqual([
      "server/catalog.ts",
      "server/connection-vault.ts",
      "server/files.ts",
      "server/query-run.ts",
      "server/resource-load.ts",
    ]);
    // Nadie en la app llama directo a los métodos de una sesión que entregan filas...
    expect(using(/\bsession\s*\.\s*(execute|start|collect)\s*\(/)).toEqual([]);
    // ...salvo `server/files.ts`, que lee el archivo subido para copiarlo al almacén de
    // materialización (tarea 17, ADR 0040). Abre el archivo en dos lugares, la vista previa
    // (devuelve filas) y la carga (las copia a una tabla y dice en qué fila falla), y los dos
    // exigen antes ver todo lo que hay en el almacén (`assertFullConnectionAccess`); lo que se
    // consulta después pasa por el motor, con su decisión de acceso.
    expect(using(/\bsession\s*\.\s*read\s*\(/)).toEqual([
      "server/files.ts",
      "server/resource-load.ts",
    ]);
    const loader = files.find((f) => f.file === "server/files.ts")?.text ?? "";
    const opens = [...loader.matchAll(/(?<!function )\bopenSource\(/g)].map((m) => m.index);
    expect(opens).toHaveLength(2);
    for (const at of opens) {
      // Desde donde empieza la función que abre el archivo hasta donde lo abre.
      const before = loader.slice(loader.lastIndexOf("\nexport async function ", at), at);
      expect(before).toMatch(/^\nexport async function (previewUpload|loadUpload)\b/);
      expect(before).toMatch(/await assertFullConnectionAccess\(/);
    }
    // `server/resource-load.ts` lee un recurso en los mismos tres pasos (ADR 0091): la vista previa
    // abre la fuente, y cargar y refrescar la abren por `copyResource`, que no se exporta. Cada
    // quien pide antes ver todo lo que hay en el almacén.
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
        // `copyResource` no pregunta: quienes la llaman, que comprueba el segundo `guarded`.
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
    // Tampoco con el método suelto. `execute` y `read` no los saca nadie de una sesión, ni los
    // llama por `.call`, `.apply` o `.bind`: la excepción de abajo no los cubre (revisión).
    expect(using(/\b(execute|read)\s*\.\s*(call|apply|bind)\s*\(/)).toEqual([]);
    expect(using(/\{[^{}]*\b(execute|read)\b[^{}]*\}\s*=\s*(await\s+)?session\b/)).toEqual([]);
    // Salvo quien conduce una fuente que lanza trabajos (la cola, tarea 11): lanza con `start` y
    // arma con `collect` la sesión que después lee el motor. No ejecuta: `QueryDriver` devuelve
    // una sesión, no filas, y `executeQuery` no aparece en ese archivo (arriba).
    expect(using(/\b(start|collect)\s*\.\s*(call|apply|bind)\s*\(/)).toEqual([
      "server/query-jobs.ts",
    ]);
    // Y un cursor lo leen solo los de su lista. `NextResponse.next()` es otra cosa.
    const readingCursors = files
      .filter((f) => /\.\s*next\s*\(/.test(f.text.replace(/\bNextResponse\s*\.\s*next\s*\(/g, "")))
      .map((f) => f.file)
      .sort();
    expect(readingCursors).toEqual(CURSOR_READERS);
  });

  it("la cola no ejecuta: lo que recoge de la fuente se lo entrega al motor", () => {
    const queue = files.find((f) => f.file === "server/query-jobs.ts")?.text ?? "";
    // `collect` aparece tres veces y ninguna más: al sacarlo de la sesión, al comprobar que la
    // fuente lo tiene, y como el `execute` de la sesión que recibe el motor. Así el cursor que
    // devuelve solo lo lee `executeQuery`, con la decisión de acceso de quien pidió.
    expect(queue.match(/\bcollect\b/g)).toHaveLength(3);
    expect(queue).toMatch(
      /execute:\s*\(request,\s*callOptions\)\s*=>\s*collect\.call\(session,\s*current,\s*\{\s*limits:\s*request\.limits\s*\},\s*callOptions\)/,
    );
    // `start` lanza el trabajo y devuelve un comprobante, no filas: una sola llamada.
    expect(queue.match(/\bstart\s*\.\s*call\s*\(/g)).toHaveLength(1);
  });

  it("el motor ejecuta en un solo lugar, con la decisión de acceso de quien pide", () => {
    const engine = files.find((f) => f.file === "server/query-run.ts")?.text ?? "";
    const calls = [...engine.matchAll(/\bexecuteQuery\s*\(\s*\{([^}]*)\}/g)];
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toMatch(/\baccess\b/);
    // La decisión sale de la política del dataset; si no, se exige ver toda la conexión.
    expect(engine).toMatch(/\bdatasetAccessDecision\s*\(/);
    expect(engine).toMatch(/\bassertFullConnectionAccess\s*\(/);
  });

  it("al motor lo llaman solo las superficies de la lista", () => {
    const callers = using(/\brunQuery\s*\(/).filter((file) => file !== "server/query-run.ts");
    expect(callers).toEqual(ENGINE_CALLERS);
  });

  it("lo que se lee para un agente se pide como agente (ADR 0271)", () => {
    // Sin decirlo, el motor lo toma por la persona: no mira el nivel de la conexión y le entrega
    // las columnas sensibles que ella ve.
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
    // El motor de forma trabaja sobre las filas que recibe. En la app lo llama solo el hilo de las
    // formas (ADR 0175), que recibe de `runShapedQuery` y de la entrada de la comparación lo que
    // estas le pidieron a `runQuery` con el actor de quien pide.
    // `page-shape-check.ts` (ADR 0177) lo corre al publicar sobre las columnas de un dataset, sin
    // filas leídas: abajo se comprueba que no pueda pedirlas.
    expect(using(/\bshapeResult\s*\(/)).toEqual([
      "server/page-shape-check.ts",
      "server/shape-worker.ts",
    ]);
    // Lo de `formula-context.ts` dice de qué tipo es cada columna (ADR 0274): se revisa igual.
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
    // El grupo aplica formas sobre las filas que recibe, sea de quien sea: si otra superficie lo
    // llamara con filas suyas, saltaría la puerta de `runQuery` (ADR 0175).
    // Las páginas lo reciben (`page-api.ts`) solo para la revisión al publicar, que no lleva filas
    // (ADR 0177): en `PageDeps` el tipo les deja ver `review` y nada más.
    // La entrada de la comparación le entrega lo que ella le pidió a `runQuery` (ADR 0264).
    expect(using(/\bshapeRunner\s*\(|\bnew ShapeRunner\s*\(/)).toEqual([
      // Solo pruebas: arranca el grupo ya compilado (ADR 0263) y se lo pasa a `runShapedQuery`.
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
    // Alinear dos resultados es trabajar sobre filas ya leídas: en la app, solo en el hilo de formas,
    // con lo que le entregó la entrada de la comparación. La
    // revisión al publicar corre `compareMeasure` y `comparePeriod` sin filas (ADR 0177): la prueba
    // de la entrada del motor de forma, arriba, comprueba que ese archivo no puede pedirlas.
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
 * Quienes cargan una tabla al almacén. Una carga dice qué espera de la fila de ese nombre: que
 * sea nueva (`onlyNew`) o cuál reemplaza (`replaces`). Sin decirlo, `materialize` toma la que
 * haya: cargar con el nombre de una tabla que ya existe se la llevaría sin aviso, con su origen
 * (revisión de la tarea 28, ADR 0091). Quien sume otra carga se agrega aquí, pasando lo que
 * resuelve `loadTargetOf` o la fila que leyó.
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
        // Los argumentos de la llamada: hasta el cierre del objeto que recibe.
        const args = text.slice(at, text.indexOf("\n    });", at));
        expect(args, file).toMatch(/\.\.\.(input\.)?claim\b/);
      }
      // Y lo que se pasa sale de la petición revisada o de la fila que se leyó, no de un valor fijo.
      expect(text, file).toMatch(/\bloadTargetOf\s*\(/);
    }
    // El refresco dice además qué carga leyó: sus opciones salieron de la fila.
    const resources = files.find((f) => f.file === "server/resource-load.ts")?.text ?? "";
    expect(resources).toMatch(
      /claim:\s*\{\s*replaces:\s*\{\s*id:\s*row\.id,\s*loadId:\s*row\.loadId\s*\}\s*\}/,
    );
  });
});
