// La lista de rutas sensibles (docs/templates/sensitive-routes.md) decide qué PR no entra a main sin
// su revisión propia. Estas pruebas corren el comando tal como está escrito ahí, sobre archivos de
// muestra del repo.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const LISTA = "docs/templates/sensitive-routes.txt";
const doc = readFileSync(join(RAIZ, "docs/templates/sensitive-routes.md"), "utf8");
const expresiones = readFileSync(join(RAIZ, LISTA), "utf8").split("\n").filter(Boolean);

/** Un archivo cambiado (M), agregado (A) o borrado (D), como lo imprime `git diff --name-status`. */
const cambiado = (ruta) => ["M", ruta];
const agregado = (ruta) => ["A", ruta];
const borrado = (ruta) => ["D", ruta];

/**
 * Lo que tiene que quedar marcado, por fila de la tabla (su columna «Qué protege»): al menos un
 * archivo por cada ruta que la fila nombra. Quien agrega una ruta sensible suma aquí su muestra.
 */
const MARCADOS = {
  "El contrato del conector y su suite": [
    cambiado("packages/connectors/src/connector.ts"),
    cambiado("packages/connectors/src/conformance/checks.ts"),
    borrado("packages/connectors/src/connector.test.ts"),
  ],
  "Permisos y acceso a datos": [
    cambiado("packages/core/src/permissions.ts"),
    cambiado("packages/core/src/data-access.ts"),
    cambiado("packages/core/src/agent-output.ts"),
    cambiado("packages/core/src/data-model.ts"),
    cambiado("packages/core/src/data-model-question.test.ts"),
    cambiado("packages/core/src/permissions.matrix.test.ts"),
  ],
  Secretos: [
    cambiado("packages/core/src/secrets.ts"),
    cambiado("packages/platform/src/secrets/reseal.ts"),
    cambiado("packages/platform/src/secrets/reseal.test.ts"),
  ],
  "Documentos guardados y su versión": [
    cambiado("packages/core/src/documents.ts"),
    cambiado("packages/core/src/documents-problems.test.ts"),
    cambiado("packages/core/schemas/theme.v2.json"),
    cambiado("packages/core/factory-themes/v4.json"),
  ],
  "Los contratos de página y de widget": [
    cambiado("packages/core/src/page-document.ts"),
    cambiado("packages/core/src/page-document.test.ts"),
    cambiado("packages/core/src/widget-option-patterns.ts"),
    cambiado("packages/widgets/src/manifest.ts"),
    cambiado("packages/widgets/src/testing/schemas/bar.v1.json"),
  ],
  "El contrato de herramienta de los agentes": [
    cambiado("packages/tools/src/run.ts"),
    cambiado("packages/tools/src/suite.test.ts"),
  ],
  "La puerta de los agentes externos": [
    cambiado("apps/web/src/server/agent-door/door.ts"),
    cambiado("apps/web/src/server/agent-tools/README.md"),
    cambiado("apps/web/src/app/api/mcp/route.ts"),
  ],
  "SQL escrito por el usuario": [
    cambiado("packages/query/src/compile.ts"),
    cambiado("packages/query/src/malicious.test.ts"),
  ],
  "Los adaptadores de cada conector": [cambiado("packages/connector-postgres/src/session.ts")],
  "Lo que comparten los conectores": [cambiado("packages/source-kit/src/service-account.ts")],
  "El almacén con rol aislado": [
    cambiado("packages/platform/src/materialization/isolation.ts"),
    cambiado("packages/platform/src/materialization/postgres.test.ts"),
  ],
  "Las migraciones y su candado": [
    cambiado("packages/db/src/migrate.ts"),
    cambiado("packages/db/src/migrate-journal.test.ts"),
  ],
  "El motor y la salida de datos en la app": [
    cambiado("apps/web/src/server/query-run.ts"),
    cambiado("apps/web/src/server/data-access.ts"),
    cambiado("apps/web/src/server/agent-data.ts"),
    cambiado("apps/web/src/server/access.ts"),
  ],
  "Sesión, miembros y guardas de la app": [
    cambiado("apps/web/src/server/auth/policy.ts"),
    cambiado("apps/web/src/server/auth/auth.test.ts"),
    cambiado("apps/web/src/server/members.ts"),
    cambiado("apps/web/src/server/invitations.ts"),
    cambiado("apps/web/src/server/request-guard.ts"),
    cambiado("apps/web/src/proxy.ts"),
  ],
  "Secretos y red de las conexiones": [
    cambiado("apps/web/src/server/connections.ts"),
    cambiado("apps/web/src/server/secrets.ts"),
    cambiado("apps/web/src/server/connection-vault.ts"),
    cambiado("apps/web/src/server/connector-network.ts"),
  ],
  "Qué conectores lleva la app y su imagen": [
    cambiado(".pnpmfile.cjs"),
    cambiado("scripts/connectors-installed.cjs"),
    cambiado("scripts/generar-conectores.mjs"),
    cambiado("scripts/imagen-afectada.mjs"),
  ],
  "La compuerta de pruebas y lo que la sostiene": [
    cambiado("scripts/compuerta/index.mjs"),
    cambiado("scripts/compuerta.test.mjs"),
    cambiado("scripts/compuerta-k1.test.mjs"),
    cambiado(".github/workflows/ci.yml"),
    cambiado("biome.json"),
    cambiado("turbo.json"),
    cambiado("apps/web/playwright.config.ts"),
    cambiado("packages/db/src/test-gate.ts"),
    cambiado("packages/db/src/test-gate.test.ts"),
    cambiado("packages/platform/src/testing/clock.ts"),
    cambiado("packages/connectors/src/testing/services.ts"),
    cambiado("deploy/llamado-directo.mjs"),
    cambiado("deploy/llamado-directo.test.mjs"),
  ],
  "Cómo resuelve la app sus imports": [
    cambiado("apps/web/tsconfig.json"),
    cambiado("tsconfig.base.json"),
    cambiado("apps/web/next.config.ts"),
  ],
  "El motor, la caché y la cola": [
    cambiado("apps/web/src/server/query-jobs.ts"),
    cambiado("apps/web/src/server/cache-settings.ts"),
    cambiado("apps/web/src/server/prewarm.ts"),
    cambiado("apps/web/src/server/saved-copy.ts"),
    borrado("apps/web/src/server/saved-datasets.test.ts"),
    cambiado("apps/web/src/server/dataset-chain.ts"),
    agregado("apps/web/src/server/chain-view.ts"),
    cambiado("apps/web/src/server/query-jobs.test.ts"),
    cambiado("packages/platform/src/result-cache/result-cache.ts"),
    cambiado("packages/platform/src/cache/redis.ts"),
    cambiado("packages/platform/src/cache/redis.test.ts"),
  ],
  "Publicar páginas y el motor de forma": [
    cambiado("apps/web/src/server/pages.ts"),
    cambiado("apps/web/src/server/page-references.ts"),
    cambiado("apps/web/src/server/page-shape-check.ts"),
    cambiado("apps/web/src/server/page-viewer.ts"),
    cambiado("apps/web/src/server/page-data.ts"),
    borrado("apps/web/src/server/page-data.test.ts"),
    cambiado("apps/web/src/server/shape-runner.ts"),
    cambiado("apps/web/src/server/shape-worker.ts"),
    cambiado("apps/web/src/app/api/w/[slug]/pages/[pageId]/versions/[versionId]/publish/route.ts"),
    cambiado("apps/web/src/app/api/w/[slug]/pages/route.ts"),
    borrado("apps/web/src/server/pages.test.ts"),
  ],
  "Modelos de datos guardados": [
    cambiado("apps/web/src/server/data-models.ts"),
    cambiado("apps/web/src/server/model-query.ts"),
    cambiado("apps/web/src/server/page-models.ts"),
    cambiado("apps/web/src/app/api/w/[slug]/models/route.ts"),
  ],
  "Las imágenes de otro origen": [
    cambiado("apps/web/src/server/image-fetch.ts"),
    cambiado("apps/web/src/server/image-fetch.test.ts"),
    cambiado("apps/web/src/server/page-images.ts"),
    borrado("apps/web/src/server/page-images.test.ts"),
    cambiado("scripts/widgets-de-prueba-en-armado.mjs"),
    cambiado("apps/web/src/server/image-fetch-slots.ts"),
    cambiado("apps/web/e2e/origen-de-imagenes.ts"),
    cambiado("apps/web/e2e/serve.ts"),
  ],
};

/** Lo que la lista deja fuera. */
const SIN_MARCAR = [
  // Lo que `sensitive-routes.md` dice que queda fuera a propósito.
  cambiado("apps/web/src/server/datasets.ts"),
  cambiado("apps/web/src/server/files.ts"),
  // Vecinos de la fila de páginas: el pedido de una página y su preferencia no deciden qué se
  // publica ni qué se ve.
  cambiado("apps/web/src/server/page-api.ts"),
  cambiado("apps/web/src/server/page-preference.ts"),
  cambiado("apps/web/src/app/api/health/route.ts"),
  cambiado("apps/web/vitest.config.ts"),
  // Vecinos de una ruta sensible: la expresión no puede ensancharse hasta ellos.
  cambiado("packages/core/src/errors.ts"),
  cambiado("packages/db/src/client.ts"),
  cambiado("apps/web/package.json"),
  cambiado("scripts/check-deps.mjs"),
  // Vecino de la fila de imágenes: la prueba del buscador.
  cambiado("scripts/widgets-de-prueba-en-armado.test.mjs"),
  // Vecinos del arnés de imágenes: los otros archivos de los recorridos.
  cambiado("apps/web/e2e/env.ts"),
  cambiado("apps/web/e2e/imagenes-de-otro-origen.spec.ts"),
];

/** Lo que decide el estado del cambio: una prueba agregada no cuenta; cambiada o borrada, sí. */
const POR_ESTADO = [
  { cambio: agregado("packages/core/src/page-document.test.ts"), marca: false },
  { cambio: cambiado("packages/core/src/page-document.test.ts"), marca: true },
  { cambio: borrado("packages/core/src/page-document.test.ts"), marca: true },
  { cambio: agregado("packages/platform/src/testing/clock.ts"), marca: false },
  { cambio: cambiado("packages/platform/src/testing/clock.ts"), marca: true },
  { cambio: borrado("packages/platform/src/testing/clock.ts"), marca: true },
  { cambio: agregado("packages/core/src/page-document.ts"), marca: true },
];

/** El comando de «Cómo se mira», sin las dos líneas que le piden los cambios a git. */
function filtroDelDocumento() {
  const bloque = [...doc.matchAll(/```sh\n([\s\S]*?)```/g)]
    .map((m) => m[1])
    .find((b) => b.includes(LISTA));
  assert.ok(bloque, "sensitive-routes.md ya no trae el comando");
  const lineas = bloque.trimEnd().split("\n");
  const diff = lineas.findIndex((l) => l.startsWith("git diff --name-status "));
  assert.ok(diff >= 0, "el comando ya no parte de `git diff --name-status`");
  return lineas
    .slice(diff + 1)
    .join("\n")
    .replace(/^\s*\|/, "");
}

const temporal = mkdtempSync(join(tmpdir(), "rutas-sensibles-"));
after(() => rmSync(temporal, { recursive: true, force: true }));

/** Las rutas de `cambios` que el comando marca, con `lista` como archivo de expresiones. */
function marcadas(cambios, lista = LISTA) {
  const filtro = filtroDelDocumento();
  const r = spawnSync("sh", ["-c", filtro.replace(LISTA, '"$1"'), "sh", lista], {
    cwd: RAIZ,
    input: cambios.map((c) => `${c.join("\t")}\n`).join(""),
    encoding: "utf8",
    timeout: 10_000,
  });
  // `grep` sale 1 cuando no marca nada; cualquier otra salida es un comando que no corrió.
  assert.ok(r.status === 0 || r.status === 1, `el comando falló: ${r.error ?? r.stderr}`);
  assert.equal(r.stderr, "");
  return r.stdout.split("\n").filter(Boolean);
}

const rutas = (cambios) => cambios.map(([, ruta]) => ruta);

/**
 * Las rutas que una fila de la tabla nombra entre comillas invertidas para decir que quedan fuera.
 * La prueba exige que la fila las siga nombrando, que nombren algún archivo y que ninguno se marque.
 */
const NOMBRADAS_FUERA = {
  "La compuerta de pruebas y lo que la sostiene": ["*/*/vitest.config.ts"],
};

/** Los archivos del repo, como los ve git. */
const ARCHIVOS = (() => {
  const r = spawnSync("git", ["ls-files"], { cwd: RAIZ, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0, `git ls-files falló: ${r.error ?? r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
})();

/** Las filas de la tabla de «La lista» de `texto`: su nombre y las rutas de su celda «Rutas». */
function filasDeLaTabla(texto) {
  const tabla = texto.split("\n## La lista\n")[1]?.split("\n## ")[0] ?? "";
  return tabla
    .split("\n")
    .filter((l) => l.startsWith("| "))
    .map((l) => l.split("|"))
    .map(([, fila, celda]) => ({
      fila: fila.trim(),
      rutas: [...celda.matchAll(/`([^`]+)`/g)].map((m) => m[1]),
    }))
    .filter(({ fila }) => fila !== "Qué protege" && !/^-+$/.test(fila));
}

/**
 * Los archivos que una ruta de la tabla nombra. Toda ruta parte de la raíz del repo: `*` es cualquier
 * trozo de un nombre, y una ruta que termina en `/` es todo lo que hay debajo.
 */
function nombra(ruta) {
  const cuerpo = ruta.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
  return new RegExp(`^${cuerpo}${ruta.endsWith("/") ? "" : "$"}`);
}

/**
 * Lo que no cuadra entre la tabla de `texto` y la lista `lista`, como «fila: qué». Cada ruta de la
 * tabla tiene una muestra en su fila, y todo archivo del repo que nombra queda marcado; lo nombrado
 * fuera sigue en su fila y no se marca.
 */
function revisarTabla(texto, lista = LISTA) {
  const marcados = new Set(marcadas(ARCHIVOS.map(cambiado), lista));
  const out = [];
  const filas = filasDeLaTabla(texto);
  for (const { fila, rutas: nombradas } of filas) {
    if (nombradas.length === 0) out.push(`${fila}: no nombra ninguna ruta`);
    const muestras = rutas(MARCADOS[fila] ?? []);
    const fuera = NOMBRADAS_FUERA[fila] ?? [];
    for (const ruta of nombradas) {
      const archivos = ARCHIVOS.filter((archivo) => nombra(ruta).test(archivo));
      if (archivos.length === 0) out.push(`${fila}: ${ruta} no nombra ningún archivo`);
      if (fuera.includes(ruta)) {
        for (const a of archivos.filter((a) => marcados.has(a))) out.push(`${fila}: ${a} se marca`);
        continue;
      }
      if (!muestras.some((m) => nombra(ruta).test(m))) out.push(`${fila}: ${ruta} sin muestra`);
      for (const a of archivos.filter((a) => !marcados.has(a)))
        out.push(`${fila}: ${a} sin marcar`);
    }
  }
  for (const [fila, fuera] of Object.entries(NOMBRADAS_FUERA)) {
    const nombradas = filas.find((f) => f.fila === fila)?.rutas ?? [];
    for (const ruta of fuera.filter((r) => !nombradas.includes(r))) {
      out.push(`${fila}: ya no nombra ${ruta}`);
    }
  }
  return out;
}

/** `doc` con la fila que empieza con `fila` cambiada por `cambio`. */
function conFila(fila, cambio) {
  const linea = doc.split("\n").find((l) => l.startsWith(`| ${fila} `));
  assert.ok(linea, `la tabla ya no trae la fila «${fila}»`);
  const nuevo = doc.replace(linea, cambio(linea));
  assert.notEqual(nuevo, doc, "el cambio no cambió la tabla");
  return nuevo;
}

const PERMISOS = "Permisos y acceso a datos";
const COMPUERTA = "La compuerta de pruebas y lo que la sostiene";

test("cada fila de la tabla tiene sus archivos de muestra, y ninguna muestra sobra", () => {
  const filas = filasDeLaTabla(doc).map(({ fila }) => fila);
  assert.deepEqual(Object.keys(MARCADOS).sort(), filas.sort());
});

test("todo lo que nombra la tabla queda marcado y tiene su muestra", () => {
  // Una ruta que solo estaba en una celda, sin expresión ni muestra, no la miraba nadie.
  assert.deepEqual(revisarTabla(doc), []);
});

test("una ruta nueva en la tabla, sin su muestra, da rojo aunque ya tenga expresión", () => {
  // Esta regla no lee la lista para la muestra: aunque la ruta ya tenga su expresión (por ejemplo,
  // como otra alternativa de `(permissions|data-access|…)`, que «cada línea es necesaria» no ve),
  // sin muestra da rojo.
  const roles = "`packages/core/src/roles*`";
  const enFila = conFila(PERMISOS, (l) =>
    l.replace("`packages/core/src/data-access*`", `$&, ${roles}`),
  );
  const lista = join(temporal, "con-roles.txt");
  writeFileSync(
    lista,
    readFileSync(join(RAIZ, LISTA), "utf8").replace("|documents)", "|documents|roles)"),
  );
  for (const conLista of [LISTA, lista]) {
    assert.deepEqual(revisarTabla(enFila, conLista), [
      `${PERMISOS}: packages/core/src/roles* no nombra ningún archivo`,
      `${PERMISOS}: packages/core/src/roles* sin muestra`,
    ]);
  }
  const filaNueva = conFila(PERMISOS, (l) => `${l}\n| Una fila nueva | ${roles} |`);
  assert.deepEqual(revisarTabla(filaNueva), [
    "Una fila nueva: packages/core/src/roles* no nombra ningún archivo",
    "Una fila nueva: packages/core/src/roles* sin muestra",
  ]);
  const sinRutas = conFila(PERMISOS, (l) => `${l}\n| Una fila sin rutas | texto |`);
  assert.deepEqual(revisarTabla(sinRutas), ["Una fila sin rutas: no nombra ninguna ruta"]);
});

test("una ruta más ancha que su expresión da rojo con lo que deja sin marcar", () => {
  // `data*` calza con la muestra de `data-access.ts`, pero nombra también lo demás de core que
  // empieza con `data` y no está en la lista: los datasets y lo que venga.
  const ancha = conFila(PERMISOS, (l) =>
    l.replace("`packages/core/src/data-access*`", "`packages/core/src/data*`"),
  );
  const sinMarcar = ARCHIVOS.filter((a) => /^packages\/core\/src\/data(?!-access|-model)/.test(a));
  assert.ok(sinMarcar.length > 0, "core ya no tiene otros archivos que empiecen con data");
  assert.deepEqual(
    revisarTabla(ancha),
    sinMarcar.map((a) => `${PERMISOS}: ${a} sin marcar`),
  );
  // Un nombre suelto parte de la raíz: no lo satisface un archivo de otra carpeta.
  const suelto = conFila("Sesión, miembros y guardas de la app", (l) =>
    l.replace("`apps/web/src/proxy.ts`", "`policy.ts`"),
  );
  assert.deepEqual(revisarTabla(suelto), [
    "Sesión, miembros y guardas de la app: policy.ts no nombra ningún archivo",
    "Sesión, miembros y guardas de la app: policy.ts sin muestra",
  ]);
});

test("lo nombrado fuera da rojo si deja la tabla o si pasa a marcarse", () => {
  const sinFuera = conFila(COMPUERTA, (l) =>
    l.replace("`*/*/vitest.config.ts`", "vitest.config.ts"),
  );
  assert.deepEqual(revisarTabla(sinFuera), [`${COMPUERTA}: ya no nombra */*/vitest.config.ts`]);
  const lista = join(temporal, "con-vitest.txt");
  writeFileSync(
    lista,
    `${readFileSync(join(RAIZ, LISTA), "utf8")}^apps/web/vitest\\.config\\.ts$\n`,
  );
  assert.deepEqual(revisarTabla(doc, lista), [`${COMPUERTA}: apps/web/vitest.config.ts se marca`]);
});

test("cada forma de ruta de la tabla nombra lo suyo y no a su vecino", () => {
  assert.ok(nombra("packages/core/src/permissions*").test("packages/core/src/permissions.ts"));
  assert.ok(!nombra("packages/core/src/permissions*").test("packages/core/src/permissions/a.ts"));
  assert.ok(nombra("packages/query/src/").test("packages/query/src/a/b.ts"));
  assert.ok(!nombra("packages/query/src/").test("packages/query/srcx/a.ts"));
  assert.ok(nombra("*/*/playwright.config.*").test("apps/web/playwright.config.ts"));
  assert.ok(!nombra("turbo.json").test("apps/web/turbo.json"));
  assert.ok(!nombra("turbo.json").test("turbo.jsonc"));
});

test("todo archivo de muestra existe: uno que se mueve no deja su muestra atrás", () => {
  const todas = rutas([...Object.values(MARCADOS).flat(), ...SIN_MARCAR]);
  todas.push(...rutas(POR_ESTADO.map((c) => c.cambio)));
  assert.deepEqual(
    todas.filter((ruta) => !existsSync(join(RAIZ, ruta))),
    [],
  );
});

for (const [fila, cambios] of Object.entries(MARCADOS)) {
  test(`marca: ${fila}`, () => {
    assert.deepEqual(marcadas(cambios), rutas(cambios));
  });
}

test("lo que la lista deja fuera no se marca", () => {
  assert.deepEqual(marcadas(SIN_MARCAR), []);
});

test("una prueba agregada no cuenta; cambiada o borrada, sí", () => {
  for (const { cambio, marca } of POR_ESTADO) {
    assert.deepEqual(marcadas([cambio]), marca ? [cambio[1]] : [], cambio.join(" "));
  }
});

test("cada línea de la lista es necesaria: sin ella, una muestra queda sin marcar", () => {
  const muestras = Object.values(MARCADOS).flat();
  const sinEfecto = expresiones.filter((_, quitada) => {
    const lista = join(temporal, "lista.txt");
    writeFileSync(
      lista,
      expresiones
        .filter((_, i) => i !== quitada)
        .join("\n")
        .concat("\n"),
    );
    return marcadas(muestras, lista).length === muestras.length;
  });
  // Una línea aquí es una ruta nueva sin su muestra, o una que otra expresión ya cubre.
  assert.deepEqual(sinEfecto, []);
});
