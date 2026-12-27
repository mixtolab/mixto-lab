import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkFile,
  LOCAL_LIST,
  readConnectorPlatforms,
  readPrivateHashes,
  sha256,
  words,
} from "./check-agnostic.mjs";

const config = {
  blockedHashes: [sha256("acmeco")],
  platforms: ["vercel", "fly.io"],
  productDirs: ["apps", "packages", "deploy"],
  platformAllowedDirs: ["deploy/examples", "docs"],
};

test("parte palabras por símbolos y por mayúsculas", () => {
  assert.deepEqual(
    [...words("acmeCoTable_x")].sort(),
    ["acme", "acmecotable", "co", "table", "x"].sort(),
  );
});

test("bloquea una palabra prohibida en cualquier archivo", () => {
  assert.equal(checkFile("docs/notas.md", "Hecho para AcmeCo.", config).length, 1);
  assert.equal(checkFile("packages/db/src/x.ts", "const acmeco_ventas = 1;", config).length, 1);
});

test("no bloquea palabras que solo contienen la prohibida", () => {
  assert.equal(checkFile("docs/notas.md", "acmecorp", config).length, 0);
});

test("el producto no nombra plataformas, la documentación sí puede", () => {
  assert.equal(checkFile("apps/web/src/a.ts", "if (process.env.VERCEL) {}", config).length, 1);
  assert.equal(checkFile("deploy/examples/x.md", "Ejemplo en vercel", config).length, 0);
  assert.equal(checkFile("docs/guia.md", "Ejemplo en vercel", config).length, 0);
});

test("la ruta del archivo también cuenta", () => {
  assert.equal(checkFile("packages/db/src/acmeco.ts", "export const x = 1;", config).length, 1);
  assert.equal(checkFile("docs/acmeco/notas.md", "Nada.", config).length, 1);
  assert.equal(
    checkFile("packages/platform/src/vercel.ts", "export const x = 1;", config).length,
    1,
  );
  assert.equal(checkFile("deploy/examples/vercel/guia.md", "Pasos.", config).length, 0);
});

test("los archivos de despliegue son producto, salvo los ejemplos por plataforma", () => {
  assert.equal(
    checkFile("deploy/compose.yml", "image: registry.vercel.example/x", config).length,
    1,
  );
  assert.equal(
    checkFile("deploy/examples/x.yml", "image: registry.vercel.example/x", config).length,
    0,
  );
});

test("encuentra una plataforma cuyo nombre lleva símbolos", () => {
  assert.equal(checkFile("apps/web/src/a.ts", 'const host = "app.fly.io";', config).length, 1);
  assert.equal(checkFile("apps/web/src/a.ts", "// se calcula on the fly", config).length, 0);
});

test("revisa zona horaria y moneda también en las migraciones SQL", () => {
  const sql = (text) => checkFile("packages/db/drizzle/0009_x.sql", text, config).length;
  assert.equal(
    sql('ALTER TABLE "workspace" ALTER "timezone" SET DEFAULT \'America/Santiago\';'),
    1,
  );
  assert.equal(sql('ALTER TABLE "workspace" ALTER "currency" SET DEFAULT \'EUR\';'), 1);
  assert.equal(sql("\"currency\" text DEFAULT 'EUR' NOT NULL,"), 1);
  assert.equal(sql('CHECK ("workspace"."currency" ~ \'^[A-Z]{3}$\')'), 0);
});

test("encuentra una moneda fija escrita de varias formas", () => {
  const code = (text) => checkFile("packages/core/src/a.ts", text, config).length;
  assert.equal(code('const o = { "currency": "EUR" };'), 1);
  assert.equal(code('const currency = "EUR";'), 1);
  assert.equal(code("const CURRENCY = 'EUR';"), 1);
  assert.equal(code("const currency = workspace.currency;"), 0);
  assert.equal(code("currency: z.string().regex(/^[A-Z]{3}$/)"), 0);
});

test("un conector nombra solo las plataformas que declara, y solo en su carpeta (ADR 0044)", () => {
  const real = JSON.parse(readFileSync(new URL("./agnostic.config.json", import.meta.url), "utf8"));
  const withBodega = {
    ...real,
    connectorPlatforms: { "packages/connector-bodega": ["googleapis"] },
  };
  const host = 'const url = "https://api.googleapis.com";';
  // Adentro de la carpeta del conector que lo declara, sí.
  assert.equal(checkFile("packages/connector-bodega/src/manifest.ts", host, withBodega).length, 0);
  // Una carpeta o un archivo cuyo nombre empieza igual no es esa carpeta.
  assert.equal(checkFile("packages/connector-bodega-otro/src/a.ts", host, withBodega).length, 1);
  assert.equal(checkFile("packages/connector-bodega.ts", host, withBodega).length, 1);
  // Ni la app, ni el motor, ni otro conector que no lo declara.
  assert.equal(checkFile("apps/web/src/server/connectors.ts", host, withBodega).length, 1);
  assert.equal(checkFile("packages/query/src/execute.ts", host, withBodega).length, 1);
  assert.equal(checkFile("packages/connector-postgres/src/a.ts", host, withBodega).length, 1);
  // Declarar una plataforma no libera las demás.
  assert.equal(
    checkFile(
      "packages/connector-bodega/src/a.ts",
      'const a = "https://x.cloudflare.com";',
      withBodega,
    ).length,
    1,
  );
  // Adentro, la zona horaria fija sigue prohibida.
  assert.equal(
    checkFile("packages/connector-bodega/src/a.ts", 'const tz = "America/Santiago";', withBodega)
      .length,
    1,
  );
  // La lista de carpetas permitidas ya no nombra ningún conector.
  assert.deepEqual(
    real.platformAllowedDirs.filter((dir) => dir.startsWith("packages/")),
    [],
  );
});

test("la declaración de plataformas se lee del package.json de cada conector", () => {
  const root = mkdtempSync(join(tmpdir(), "agnostico-"));
  try {
    for (const [name, mixto] of [
      ["connector-a", { platforms: ["googleapis"] }],
      ["connector-b", {}],
      ["connector-c", { platforms: "googleapis" }],
    ]) {
      mkdirSync(join(root, "packages", name), { recursive: true });
      writeFileSync(join(root, "packages", name, "package.json"), JSON.stringify({ name, mixto }));
    }
    mkdirSync(join(root, "packages", "query"), { recursive: true });
    writeFileSync(
      join(root, "packages", "query", "package.json"),
      JSON.stringify({ name: "query", mixto: { platforms: ["aws"] } }),
    );
    const { map, problems } = readConnectorPlatforms(root);
    assert.deepEqual(map, { "packages/connector-a": ["googleapis"] });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /connector-c/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("el producto no fija zona horaria ni moneda fuera de las pruebas", () => {
  assert.equal(
    checkFile("packages/core/src/a.ts", 'const tz = "America/Santiago";', config).length,
    1,
  );
  assert.equal(checkFile("packages/core/src/a.ts", "fmt({ currency: 'EUR' })", config).length, 1);
  assert.equal(
    checkFile("packages/core/src/a.test.ts", 'const tz = "America/Santiago";', config).length,
    0,
  );
  assert.equal(
    checkFile("packages/core/src/a.ts", "const tz = workspace.timezone;", config).length,
    0,
  );
});

test("la lista privada de palabras prohibidas sale del entorno y del archivo local", () => {
  const dir = mkdtempSync(join(tmpdir(), "agnostico-"));
  try {
    assert.deepEqual(readPrivateHashes(dir, {}), []);
    writeFileSync(join(dir, LOCAL_LIST), JSON.stringify({ blockedHashes: [sha256("beta")] }));
    const env = { MIXTO_BLOCKED_HASHES: `${sha256("alfa")}, ${sha256("beta")}` };
    assert.deepEqual(readPrivateHashes(dir, env), [sha256("alfa"), sha256("beta")]);
    // Una palabra escrita en vez de su huella corta, sin repetirla en el mensaje.
    assert.throws(
      () => readPrivateHashes(dir, { MIXTO_BLOCKED_HASHES: "acmeco" }),
      (error) => /huella/.test(error.message) && !/acmeco/.test(error.message),
    );
    writeFileSync(join(dir, LOCAL_LIST), JSON.stringify({ hashes: [] }));
    assert.throws(() => readPrivateHashes(dir, {}), /blockedHashes/);
    writeFileSync(join(dir, LOCAL_LIST), "{");
    assert.throws(() => readPrivateHashes(dir, {}), SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("el nombre del producto va completo, también si se corta en dos líneas (ADR 0230)", () => {
  const productName = { short: "Mixto", rest: "Lab", allowedIn: ["docs/marca/"] };
  const check = (path, text) => checkFile(path, text, { ...config, productName });
  assert.deepEqual(check("README.md", "# Mixto Lab\nUn caso mixto y el repo Mixto_lab."), []);
  assert.deepEqual(check("docs/a.md", "> Se llama Mixto\n> Lab desde hoy."), []);
  assert.deepEqual(check("scripts/a.sh", "# Instala Mixto\n# Lab en un comando."), []);
  assert.deepEqual(check("docs/marca/nota.md", "Antes era Mixto."), []);
  assert.deepEqual(check("apps/web/messages/es.json", '{\n  "name": "Mixto"\n}'), [
    'apps/web/messages/es.json:2: el nombre es "Mixto Lab", completo',
  ]);
  assert.equal(check("README.md", "Mixto solo lee.\nMixto Labs no vale.").length, 2);
});

test("el producto no fija el país de números y fechas", () => {
  const found = checkFile("apps/web/src/x.ts", 'new Intl.NumberFormat("es-CL")', config);
  assert.deepEqual(found, ["apps/web/src/x.ts: fija el país de números y fechas"]);
  assert.deepEqual(checkFile("apps/web/src/x.ts", "const region = 'es-419';", config).length, 1);
  assert.deepEqual(checkFile("apps/web/src/x.ts", 'new Intl.NumberFormat("es")', config), []);
  assert.deepEqual(checkFile("apps/web/src/x.test.ts", 'locale: "es-CL"', config), []);
  assert.deepEqual(checkFile("apps/web/e2e/x.ts", 'locale: "es-CL"', config), []);
  assert.deepEqual(checkFile("apps/web/playwright.config.ts", 'locale: "es-ES"', config), []);
});

/**
 * Corre el guion como lo corre CI, en un repo de mentira cuya lista del repo sí trae una palabra.
 * Con `porEnlace` se llama por un enlace a la carpeta, como queda la temporal de macOS.
 */
function correrSinNada(env, { archivos = {}, porEnlace = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agnostico-"));
  const enlace = `${dir}-enlace`;
  try {
    mkdirSync(join(dir, "scripts"));
    const guion = join(dir, "scripts", "check-agnostic.mjs");
    copyFileSync(fileURLToPath(new URL("check-agnostic.mjs", import.meta.url)), guion);
    mkdirSync(join(dir, "deploy"));
    copyFileSync(
      fileURLToPath(new URL("../deploy/llamado-directo.mjs", import.meta.url)),
      join(dir, "deploy", "llamado-directo.mjs"),
    );
    writeFileSync(
      join(dir, "scripts", "agnostic.config.json"),
      JSON.stringify({ ...config, blockedHashes: [sha256("publica")] }),
    );
    for (const [nombre, texto] of Object.entries(archivos)) {
      writeFileSync(join(dir, nombre), texto);
    }
    execFileSync("git", ["init", "--quiet"], { cwd: dir });
    if (porEnlace) symlinkSync(dir, enlace);
    const limpio = { ...process.env };
    delete limpio.MIXTO_BLOCKED_HASHES;
    delete limpio.MIXTO_REQUIRE_BLOCKED_HASHES;
    delete limpio.GITHUB_ACTIONS;
    const llamado = porEnlace ? join(enlace, "scripts", "check-agnostic.mjs") : guion;
    return spawnSync(process.execPath, [llamado], { encoding: "utf8", env: { ...limpio, ...env } });
  } finally {
    rmSync(enlace, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

test("sin lista privada avisa, y la palabra que va en el repo no cuenta como lista (ADR 0260)", () => {
  const enUnEquipo = correrSinNada({});
  assert.equal(enUnEquipo.status, 0);
  assert.match(enUnEquipo.stderr, /^Aviso: Sin lista privada .*MIXTO_BLOCKED_HASHES/m);
  const enUnPr = correrSinNada({ GITHUB_ACTIONS: "true", MIXTO_REQUIRE_BLOCKED_HASHES: "false" });
  assert.equal(enUnPr.status, 0);
  assert.match(enUnPr.stdout, /^::warning::Sin lista privada .*MIXTO_BLOCKED_HASHES/m);
});

test("llamado por un enlace revisa igual: no sale en verde sin mirar (ADR 0260)", () => {
  const limpio = correrSinNada({}, { porEnlace: true });
  assert.equal(limpio.status, 0, limpio.stderr);
  assert.match(limpio.stdout, /1 palabras prohibidas vigiladas, sin problemas/);
  const sucio = correrSinNada({}, { porEnlace: true, archivos: { "nota.txt": "publica" } });
  assert.equal(sucio.status, 1);
  assert.match(sucio.stderr, /nota\.txt: contiene una palabra prohibida/);
});

test("donde la lista es obligatoria, falla sin ella y pasa con ella (ADR 0260)", () => {
  const obliga = { GITHUB_ACTIONS: "true", MIXTO_REQUIRE_BLOCKED_HASHES: "true" };
  // Un secreto que no existe llega como texto vacío.
  const sin = correrSinNada({ ...obliga, MIXTO_BLOCKED_HASHES: "" });
  assert.equal(sin.status, 1);
  assert.match(sin.stdout, /^::error::Sin lista privada .*MIXTO_BLOCKED_HASHES/m);
  const con = correrSinNada({ ...obliga, MIXTO_BLOCKED_HASHES: sha256("qwzjk") });
  assert.equal(con.status, 0, con.stderr);
  assert.doesNotMatch(`${con.stdout}${con.stderr}`, /Sin lista privada/);
});

test("CI exige la lista privada en un push a main de un repo que no es fork (ADR 0260)", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const paso = ci.slice(ci.indexOf("- run: node scripts/check-agnostic.mjs"));
  const exige =
    "MIXTO_REQUIRE_BLOCKED_HASHES: ${{ github.event_name == 'push' && " +
    "github.event.repository.fork == false }}";
  assert.ok(
    paso.slice(0, paso.indexOf("\n  lint:")).includes(exige),
    "el paso de la regla ya no exige la lista en main",
  );
  // La condición vale para main porque el único push que dispara CI es el de main.
  assert.match(ci, /\n {2}push:\n {4}branches: \[main\]\n/);
});
