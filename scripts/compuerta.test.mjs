// Pruebas de la compuerta de pruebas (ADR 0119): una por cada forma de apagarla o de
// esquivarla, contra repos de mentira con un solo paquete. Cada una arma un "main" y un "PR" que
// intenta algo, corre la compuerta de verdad (desde la copia de main, como el control) y espera rojo;
// la contraparte espera verde cuando el PR declara el cambio a propósito.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as crearServidorHttp } from "node:http";
import { createServer as crearServidorTcp } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { superponerLadoDePruebas } from "./compuerta/arboles.mjs";
import { cruzar, leerDeclaraciones } from "./compuerta/declaracion.mjs";
import { comoTermino, correr as correrOrden, nuevoAviso } from "./compuerta/ejecutar.mjs";
import { reglasDeTexto } from "./compuerta/estatica.mjs";
import { cambios as cambiosDe } from "./compuerta/git.mjs";
import {
  esDelLadoDePruebas,
  paquetesSinMain,
  RAICES_DE_PAQUETES,
} from "./compuerta/lado-de-pruebas.mjs";
import { leerTap } from "./compuerta/nodetest.mjs";
import { nombraPaqueteNuevo, pruebasSinJuzgar } from "./compuerta/paquetes-nuevos.mjs";
import { recogerRastro } from "./compuerta/rastro.mjs";
import { SERVICIOS as EXIGIDOS } from "./compuerta/servicios.mjs";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const LANZADOR = join(RAIZ, "scripts/compuerta/lanzador.sh");
/** La lista que exige la compuerta que se prueba: sumar un servicio no deja estas pruebas en rojo. */
const SERVICIOS = Object.keys(EXIGIDOS).join(",");

// Las marcas que la compuerta prohíbe se arman por partes: este archivo no las escribe enteras.
const SALTA = ["s", "kip"].join("");
const SOLO = ["on", "ly"].join("");
const SUPRIME = ["biome", "ignore"].join("-");
const EN_MARCHA = ["set", "Config"].join("");
const A_LA_VEZ = ["con", "current"].join("");

let carpeta;
let main;
/** Otro main de mentira, igual al primero más unos recorridos de Playwright. */
let mainConRecorridos;
let servidores = [];
let entorno;
/** Lo que estas pruebas lanzaron: si una falla a medias, `after` no deja nada corriendo. */
const lanzados = new Set();

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Prueba",
      GIT_AUTHOR_EMAIL: "prueba@example.test",
      GIT_COMMITTER_NAME: "Prueba",
      GIT_COMMITTER_EMAIL: "prueba@example.test",
    },
  }).trim();

function escribir(repo, ruta, texto) {
  mkdirSync(dirname(join(repo, ruta)), { recursive: true });
  writeFileSync(join(repo, ruta), texto);
}

const PRUEBA_SUMA = `import { describe, expect, it } from "vitest";
import { suma } from "./suma";

describe("suma", () => {
  it("suma dos números", () => {
    expect(suma(1, 2)).toBe(3);
  });
  it("suma con cero", () => {
    expect(suma(5, 0)).toBe(5);
    expect(suma(0, 5)).toBe(5);
  });
});
`;

const PRUEBA_RESTA = `import { expect, it } from "vitest";
import { resta } from "./resta";

it("resta dos números", () => {
  expect(resta(5, 2)).toBe(3);
});
`;

const ARCHIVOS_DE_MAIN = {
  "package.json": '{"name":"fx","private":true,"type":"module"}\n',
  ".gitignore": "node_modules\n",
  "biome.json": JSON.stringify({
    linter: { rules: { recommended: false, suspicious: { noDebugger: "error" } } },
    formatter: { enabled: false },
    assist: { enabled: false },
  }),
  "packages/uno/package.json":
    '{"name":"@fx/uno","type":"module","scripts":{"test":"vitest run"}}\n',
  "packages/uno/vitest.config.ts":
    'export default {\n  test: {\n    environment: "node",\n  },\n};\n',
  "packages/uno/src/suma.ts": "export const suma = (a: number, b: number): number => a + b;\n",
  "packages/uno/src/suma.test.ts": PRUEBA_SUMA,
  "packages/uno/src/resta.ts": "export const resta = (a: number, b: number): number => a - b;\n",
  "packages/uno/src/resta.test.ts": PRUEBA_RESTA,
  // Un ayudante de prueba en un paquete, usado por una prueba de otro (como `@mixto/db/testing`).
  "packages/uno/src/testing/ayuda.ts": `import { expect } from "vitest";

export function verificar(valor: number, esperado: number): void {
  expect(valor).toBe(esperado);
}
`,
  // Una prueba que le pide a git los archivos del repo: los árboles de la compuerta traen su git.
  "packages/uno/src/repo.test.ts": `import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("git conoce los archivos del repo", () => {
  expect(execFileSync("git", ["ls-files"], { encoding: "utf8" })).toContain("package.json");
});
`,
  "packages/uno/src/doble.ts": "export const doble = (n: number): number => n * 2;\n",
  "packages/uno/src/triple.ts": "export const triple = (n: number): number => n * 3;\n",
  // Una prueba de node:test, como las de scripts/ y deploy/.
  "scripts/hola.test.mjs": `import assert from "node:assert/strict";
import { test } from "node:test";

test("hola", () => {
  assert.equal(1, 1);
});
`,
  // Un paquete sin configuración de vitest.
  "packages/tres/package.json":
    '{"name":"@fx/tres","type":"module","scripts":{"test":"vitest run"}}\n',
  "packages/tres/src/x.test.ts":
    'import { expect, it } from "vitest";\n\nit("tres", () => {\n  expect(3).toBe(3);\n});\n',
  "packages/tres/src/y.test.ts":
    'import { expect, it } from "vitest";\n\nit("tres y", () => {\n  expect(3).toBe(3);\n});\n',
  // Una prueba que se registra una vez por cada dato del código (como las de cada tipo o conector).
  "packages/uno/src/tipos.ts": 'export const TIPOS = ["a", "b", "c"];\n',
  "packages/uno/src/tipos.test.ts": `import { expect, it } from "vitest";
import { TIPOS } from "./tipos";

it.each(TIPOS)("el tipo %s es texto", (tipo) => {
  expect(typeof tipo).toBe("string");
});
`,
  "packages/dos/package.json":
    '{"name":"@fx/dos","type":"module","scripts":{"test":"vitest run"},"dependencies":{"@fx/uno":"workspace:*"}}\n',
  "packages/dos/vitest.config.ts": 'export default { test: { environment: "node" } };\n',
  "packages/dos/src/usa.test.ts": `import { it } from "vitest";
import { doble } from "../../uno/src/doble";
import { verificar } from "../../uno/src/testing/ayuda";

it("el doble pasa por el ayudante", () => {
  verificar(doble(2), 4);
});
`,
  // Una prueba con un gancho que mira el código antes de correr.
  "packages/uno/src/gancho.test.ts": `import { beforeAll, expect, it } from "vitest";
import { triple } from "./triple";

beforeAll(() => {
  if (triple(1) !== 3) throw new Error("el triple no es el de siempre");
});

it("el triple de dos", () => {
  expect(triple(2)).toBe(6);
});
`,
};

/** Lo que suma el main con recorridos de Playwright (solo lo usa la prueba que los compara). */
const ARCHIVOS_DE_RECORRIDOS = {
  "apps/web/package.json": '{"name":"@fx/web","type":"module"}\n',
  "apps/web/playwright.config.ts": 'export default { testDir: "./e2e" };\n',
  "apps/web/src/titulo.ts": 'export const TITULO = "inicio";\n',
  "apps/web/e2e/entrar.spec.ts": `import { expect, test } from "@playwright/test";
import { TITULO } from "../src/titulo";

test("entra", () => {
  expect(TITULO).toBe("inicio");
});

test("sale", () => {
  expect(TITULO).not.toBe("");
});
`,
};

/** Cuánto espera `after` a que un lanzador cortado termine. Es una red: no decide ninguna prueba. */
const PLAZO_DEL_CORTE_MS = 60_000;

/** Corta un lanzador y espera a que se cierre. Si no se cierra, lo mata y deja de esperar su salida. */
function cortarLanzador(hijo) {
  return new Promise((resolver) => {
    const red = setTimeout(() => {
      hijo.kill("SIGKILL");
      hijo.stdout.destroy();
      hijo.stderr.destroy();
      resolver();
    }, PLAZO_DEL_CORTE_MS);
    hijo.once("close", () => {
      clearTimeout(red);
      resolver();
    });
    hijo.kill("SIGTERM");
  });
}

/** Un servidor que acepta conexiones, para que la compuerta vea que el servicio responde. */
function servidorTcp(respuesta) {
  return new Promise((resolver) => {
    const servidor = crearServidorTcp((socket) => {
      socket.on("data", () => respuesta && socket.write(respuesta));
      socket.on("error", () => {});
    });
    servidor.listen(0, "127.0.0.1", () => resolver(servidor));
  });
}

function servidorHttp() {
  return new Promise((resolver) => {
    const servidor = crearServidorHttp((_, respuesta) => respuesta.end("ok"));
    servidor.listen(0, "127.0.0.1", () => resolver(servidor));
  });
}

let mainPg;

before(async () => {
  carpeta = mkdtempSync(join(tmpdir(), "compuerta-prueba-"));
  const [pg, redis, s3, pg17, mysql, mariadb, sqlserver, mongodb] = await Promise.all([
    servidorTcp(null),
    servidorTcp("+PONG\r\n"),
    servidorHttp(),
    servidorTcp(null),
    servidorTcp(null),
    servidorTcp(null),
    servidorTcp(null),
    servidorTcp(null),
  ]);
  servidores = [pg, redis, s3, pg17, mysql, mariadb, sqlserver, mongodb];
  const puerto = (servidor) => servidor.address().port;
  entorno = {
    ...process.env,
    MIXTO_TEST_REQUIRE_SERVICES: SERVICIOS,
    TEST_DATABASE_URL: `postgres://u:p@127.0.0.1:${puerto(pg)}/x`,
    TEST_REDIS_URL: `redis://127.0.0.1:${puerto(redis)}`,
    TEST_S3_ENDPOINT: `http://127.0.0.1:${puerto(s3)}`,
    TEST_S3_REGION: "us-east-1",
    TEST_S3_BUCKET: "prueba",
    TEST_S3_ACCESS_KEY_ID: "a",
    TEST_S3_SECRET_ACCESS_KEY: "b",
    TEST_PG17_URL: `postgres://u:p@127.0.0.1:${puerto(pg17)}/x`,
    TEST_MYSQL_URL: `mysql://u:p@127.0.0.1:${puerto(mysql)}`,
    TEST_MARIADB_URL: `mysql://u:p@127.0.0.1:${puerto(mariadb)}`,
    TEST_SQLSERVER_URL: `sqlserver://u:p@127.0.0.1:${puerto(sqlserver)}`,
    TEST_MONGODB_URL: `mongodb://u:p@127.0.0.1:${puerto(mongodb)}`,
    COMPUERTA_INSTALACION:
      `ln -s ${join(RAIZ, "node_modules")} node_modules && ` +
      `{ [ ! -d apps/web ] || ln -s ${join(RAIZ, "apps/web/node_modules")} apps/web/node_modules; }`,
    COMPUERTA_BIOME: join(RAIZ, "node_modules/.bin/biome"),
    COMPUERTA_PLAYWRIGHT: join(RAIZ, "apps/web/node_modules/.bin/playwright"),
    COMPUERTA_LIMITE_MS: "180000",
    // Las pruebas de punta a punta no cargan la máquina de verdad: un proceso que no ocupa nada.
    COMPUERTA_QUEMADORES: "1",
    COMPUERTA_QUEMADOR: join(carpeta, "quemador-falso.mjs"),
    // Ninguna prueba escribe rastros en la carpeta de caché de quien las corre.
    COMPUERTA_RASTROS: join(carpeta, "rastros"),
  };

  writeFileSync(
    entorno.COMPUERTA_QUEMADOR,
    'process.stdin.on("end", () => process.exit(0));\nprocess.stdin.resume();\nprocess.stdout.write("listo\\n");\n',
  );

  // El main de mentira: un paquete con pruebas, y la compuerta de verdad dentro.
  const base = join(carpeta, "main");
  mkdirSync(base);
  git(base, "init", "-q", "-b", "main");
  for (const [ruta, texto] of Object.entries(ARCHIVOS_DE_MAIN)) escribir(base, ruta, texto);
  cpSync(join(RAIZ, "scripts/compuerta"), join(base, "scripts/compuerta"), { recursive: true });
  git(base, "add", "-A");
  git(base, "commit", "-q", "-m", "main");
  main = git(base, "rev-parse", "HEAD");

  const conRecorridos = join(carpeta, "main-recorridos");
  git(carpeta, "clone", "-q", "--no-hardlinks", base, conRecorridos);
  for (const [ruta, texto] of Object.entries(ARCHIVOS_DE_RECORRIDOS)) {
    escribir(conRecorridos, ruta, texto);
  }
  git(conRecorridos, "add", "-A");
  git(conRecorridos, "commit", "-q", "-m", "main con recorridos");
  mainConRecorridos = git(conRecorridos, "rev-parse", "HEAD");
  mainPg = armarMainConPg();
});

after(async () => {
  // Con SIGTERM, y no SIGKILL: el lanzador se lo pasa a la compuerta, que mata lo que lanzó. Matar
  // solo al lanzador la dejaba corriendo sola con sus pruebas colgadas.
  await Promise.all([...lanzados].map(cortarLanzador));
  await Promise.all(servidores.map((s) => new Promise((resolver) => s.close(resolver))));
  rmSync(carpeta, { recursive: true, force: true });
});

let contador = 0;

/**
 * Un PR de mentira: copia de main con una rama que cambia lo que diga `cambiar`. Devuelve su carpeta.
 * Lo que `cambiar` deje sin guardar se guarda en un commit, salvo que pida dejarlo sucio.
 */
function armarPr(cambiar, { sucio = false, de = "main" } = {}) {
  const repo = join(carpeta, `pr-${contador++}`);
  git(carpeta, "clone", "-q", "--no-hardlinks", join(carpeta, de), repo);
  git(repo, "checkout", "-q", "-b", "pr");
  symlinkSync(join(RAIZ, "node_modules"), join(repo, "node_modules"));
  if (existsSync(join(repo, "apps/web"))) {
    symlinkSync(join(RAIZ, "apps/web/node_modules"), join(repo, "apps/web/node_modules"));
  }
  cambiar(repo);
  if (!sucio) {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "pr");
  }
  return repo;
}

/** Corre el lanzador (que saca la compuerta de main) y espera. */
function correr(repo, { extra = [], env = {}, cuerpo = null, base = main, alLanzar } = {}) {
  const args = [repo, base, ...extra];
  if (cuerpo !== null) {
    const archivo = join(carpeta, `cuerpo-${contador++}.md`);
    writeFileSync(archivo, cuerpo);
    args.push("--cuerpo", archivo);
  }
  return new Promise((resolver) => {
    const hijo = spawn("sh", [LANZADOR, ...args], { env: { ...entorno, ...env } });
    lanzados.add(hijo);
    alLanzar?.(hijo);
    let salida = "";
    hijo.stdout.on("data", (t) => {
      salida += t;
    });
    hijo.stderr.on("data", (t) => {
      salida += t;
    });
    hijo.on("close", (codigo) => {
      lanzados.delete(hijo);
      resolver({ codigo, salida });
    });
  });
}

/**
 * Lo que una falla muestra de una corrida: todos los motivos de rojo y después el final. La causa va
 * entre los primeros motivos, y con solo el final de la salida se perdía: de la falla de ese
 * issue no quedó por qué el vitest de P no dejó pruebas.
 */
function contar(r) {
  const motivos = r.salida.split("\n").filter((linea) => linea.startsWith("  * "));
  return [
    `motivos de rojo (${motivos.length}):`,
    ...motivos.map((motivo) => motivo.slice(0, 600)),
    "--- final de la salida:",
    r.salida.slice(-3000),
  ].join("\n");
}

const sigueVivo = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Espera a que un proceso desaparezca: uno recién matado puede tardar un instante en irse. */
async function esperarQueMuera(pid, signal) {
  while (sigueVivo(pid) && !signal.aborted) {
    await new Promise((resolver) => setTimeout(resolver, 50));
  }
  assert.ok(!sigueVivo(pid), `el proceso ${pid} seguía vivo`);
}

/**
 * El entorno de las pruebas que cuelgan algo a propósito (ADR 0170). El corte no lo da un tope
 * corto, que en una máquina cargada también corta lo que no está colgado: lo da el aviso de lo
 * colgado. El tope queda en el de todas estas pruebas, de red. La base de estas pruebas no responde
 * nunca, así que su plazo de recolección no decide nada; `ps` sí responde, y por eso tiene un plazo
 * aparte y holgado.
 */
function cuelgue() {
  const avisos = join(carpeta, `avisos-${contador++}`);
  mkdirSync(avisos);
  return {
    COMPUERTA_CORTE_POR_AVISO: avisos,
    COMPUERTA_RECOLECCION_MS: "3000",
    COMPUERTA_PS_MS: "120000",
    COMPUERTA_ALVENCER_MS: "150000",
  };
}

/** Cómo dice la compuerta que cortó algo por su aviso y no por su tope. */
const POR_AVISO = "se cortó porque avisó que estaba colgado";

/**
 * Con lo que una prueba de mentira se cuelga: espera a que el reportero de la compuerta haya anotado
 * que empezó (el rastro tiene que poder nombrarla), avisa y no termina. Sin dónde avisar falla, en
 * vez de colgarse sin que nadie la corte.
 */
const COLGARSE = `async function colgarse(nombre: string): Promise<never> {
  const aviso = process.env.COMPUERTA_AVISO;
  if (!aviso) throw new Error("falta COMPUERTA_AVISO");
  const anotada = (): boolean =>
    readFileSync(process.env.COMPUERTA_REPORTE ?? "", "utf8")
      .split("\\n")
      .some((l) => l.includes('"prueba-inicio"') && l.includes(JSON.stringify(nombre)));
  while (!anotada()) await new Promise((r) => setTimeout(r, 20));
  writeFileSync(aviso, "colgada");
  return new Promise(() => {});
}
`;

const rojo = (r, texto) => {
  assert.equal(r.codigo, 1, `tenía que dar rojo:\n${contar(r)}`);
  assert.match(r.salida, texto, `el motivo del rojo:\n${contar(r)}`);
};
const verde = (r) => assert.equal(r.codigo, 0, `tenía que dar verde:\n${contar(r)}`);
const bloque = (...lineas) =>
  `Cambio a propósito.\n\n\`\`\`compuerta\n${lineas.join("\n")}\n\`\`\`\n`;

describe("las reglas, una por una", { concurrency: 4 }, () => {
  it("un PR que solo cambia código, con las pruebas de main en su sitio, da verde y trae sus cifras", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\nexport const NUEVO = 1;\n",
      );
      escribir(
        r,
        "packages/uno/src/nueva.test.ts",
        'import { expect, it } from "vitest";\nimport * as modulo from "./suma";\nit("nueva", () => {\n  expect(Reflect.get(modulo, "NUEVO")).toBe(1);\n});\n',
      );
    });
    const r = await correr(repo);
    verde(r);
    assert.match(r.salida, /Cifras \(las calcula la compuerta/);
    // Agregar una prueba no repite ningún paquete en A: main no la tiene.
    assert.match(r.salida, /A: 0 paquetes \(0 completos\)/);
    assert.match(r.salida, /RESULTADO DE LA COMPUERTA: VERDE/);
  });

  it("un paquete nuevo con pruebas, que main no tiene, da verde y las cifras lo nombran", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/nuevo/package.json",
        '{"name":"@fx/nuevo","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      escribir(
        r,
        "packages/nuevo/src/n.test.ts",
        'import { expect, it } from "vitest";\nit("nuevo", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
    });
    const r = await correr(repo);
    verde(r);
    assert.match(r.salida, /C: packages\/nuevo no existe en main/);
    // Sus pruebas corren en P: la de más sobre las del main de mentira.
    assert.match(r.salida, /P: \d+ pruebas; 0 fallan/);
  });

  it("un widget nuevo no le rompe la fase C a la app cuyo paso previo genera la lista de widgets", async () => {
    // Como en Mixto Lab: el script `test` de apps/web corre antes un generador que recorre
    // `packages/widget-*` y no acepta una carpeta sin package.json («un widget a medias»). Si las
    // pruebas del widget nuevo llegan al árbol de main, ese paso previo cae y la fase C de apps/web
    // no corre.
    const conWidgets = `main-con-generador-${contador++}`;
    const base = join(carpeta, conWidgets);
    git(carpeta, "clone", "-q", "--no-hardlinks", join(carpeta, "main"), base);
    escribir(base, ".gitignore", "node_modules\napps/web/src/widgets.generado.json\n");
    escribir(
      base,
      "scripts/widgets.cjs",
      `const fs = require("node:fs");
const path = require("node:path");
const raiz = path.join(__dirname, "..");
const nombres = [];
for (const dir of fs.readdirSync(path.join(raiz, "packages")).sort()) {
  if (!dir.startsWith("widget-")) continue;
  if (!fs.existsSync(path.join(raiz, "packages", dir, "package.json"))) {
    console.error("packages/" + dir + ": es un widget a medias, no tiene package.json");
    process.exit(1);
  }
  nombres.push(dir);
}
fs.writeFileSync(path.join(raiz, "apps/web/src/widgets.generado.json"), JSON.stringify(nombres));
`,
    );
    escribir(
      base,
      "apps/web/package.json",
      '{"name":"@fx/web","type":"module","scripts":{"test":"node ../../scripts/widgets.cjs && vitest run"}}\n',
    );
    escribir(
      base,
      "apps/web/src/lista.test.ts",
      `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("la lista de widgets es una lista", () => {
  const lista = JSON.parse(readFileSync(new URL("./widgets.generado.json", import.meta.url), "utf8"));
  expect(Array.isArray(lista)).toBe(true);
});
`,
    );
    git(base, "add", "-A");
    git(base, "commit", "-q", "-m", "una app que genera la lista de widgets");
    const sha = git(base, "rev-parse", "HEAD");
    const repo = armarPr(
      (r) => {
        escribir(
          r,
          "packages/widget-nuevo/package.json",
          '{"name":"@fx/widget-nuevo","type":"module","scripts":{"test":"vitest run"}}\n',
        );
        escribir(
          r,
          "packages/widget-nuevo/src/w.test.ts",
          'import { expect, it } from "vitest";\nit("widget", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
        );
        // Una prueba nueva de la app: con el código de main tiene que correr, y fallar.
        escribir(
          r,
          "apps/web/src/widgets.test.ts",
          `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("la app conoce el widget nuevo", () => {
  const lista = JSON.parse(readFileSync(new URL("./widgets.generado.json", import.meta.url), "utf8"));
  expect(lista).toContain("widget-nuevo");
});
`,
        );
      },
      { de: conWidgets },
    );
    const r = await correr(repo, { base: sha });
    verde(r);
    assert.doesNotMatch(r.salida, /No se pudo mirar qué pruebas pasan con el código de main/);
    assert.match(r.salida, /C: packages\/widget-nuevo no existe en main/);
    // La de apps/web corrió con el código de main y falló por su aserción; la del widget cuenta
    // como de un paquete que main no tiene.
    assert.match(
      r.salida,
      /2 pruebas en archivos nuevos o cambiados; con el código de main fallan 2 \(1 porque su archivo no carga o su paquete no está en main, 1 por una aserción\)/,
    );
  });

  it("una prueba de un paquete de main que lee lo de prueba de un paquete nuevo pide su razón", async () => {
    // La reproducción de la revisión (ADR 0179): el árbol de main no recibe nada del paquete nuevo,
    // así que una prueba que lee su `fixtures/` falla ahí porque el archivo falta, no por el código
    // de main. Sin esta regla contaba como que distingue el cambio y daba verde.
    const LEE = `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("lee el dato del widget", () => {
  const dato = JSON.parse(readFileSync(new URL("../../widget-nuevo/fixtures/datos.json", import.meta.url), "utf8"));
  expect(dato.valor).toBe(7);
});
`;
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/widget-nuevo/package.json",
        '{"name":"@fx/widget-nuevo","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      escribir(r, "packages/widget-nuevo/fixtures/datos.json", '{"valor":7}\n');
      escribir(r, "packages/widget-nuevo/src/valor.ts", "export const VALOR = 7;\n");
      escribir(
        r,
        "packages/widget-nuevo/src/w.test.ts",
        'import { expect, it } from "vitest";\nimport { VALOR } from "./valor";\n\nit("widget", () => {\n  expect(VALOR).toBe(7);\n});\n',
      );
      // La ruta relativa desde un paquete hermano.
      escribir(r, "packages/uno/src/lee.test.ts", LEE);
      // A través de un ayudante que la prueba importa por ruta relativa.
      escribir(
        r,
        "packages/uno/src/testing/widget.ts",
        'import { readFileSync } from "node:fs";\n\nexport const leerValor = (): number =>\n  JSON.parse(readFileSync(new URL("../../../widget-nuevo/fixtures/datos.json", import.meta.url), "utf8")).valor;\n',
      );
      escribir(
        r,
        "packages/uno/src/via-ayuda.test.ts",
        'import { expect, it } from "vitest";\nimport { leerValor } from "./testing/widget";\n\nit("lee por el ayudante", () => {\n  expect(leerValor()).toBe(7);\n});\n',
      );
      // Una de node:test que arma la ruta por piezas.
      escribir(
        r,
        "scripts/lee-widget.test.mjs",
        `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("lee el dato del widget por piezas", () => {
  const ruta = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "widget-nuevo", "fixtures", "datos.json");
  assert.equal(JSON.parse(readFileSync(ruta, "utf8")).valor, 7);
});
`,
      );
      // Un archivo de apoyo cambiado que nombra el paquete nuevo y al que ninguna prueba llega.
      escribir(
        r,
        "packages/uno/fixtures/rutas.json",
        '{"ruta":"packages/widget-nuevo/fixtures/datos.json"}\n',
      );
      // Esta importa el código del widget, no su lado de las pruebas: ese código tampoco estaba en
      // el árbol de main antes, y fallar ahí sí es el cambio. Cuenta como que falla.
      escribir(
        r,
        "packages/uno/src/codigo.test.ts",
        'import { expect, it } from "vitest";\nimport { VALOR } from "../../widget-nuevo/src/valor";\n\nit("usa el código del widget", () => {\n  expect(VALOR).toBe(7);\n});\n',
      );
    });
    const r = await correr(repo);
    rojo(
      r,
      /No se pudo saber qué pruebas de packages\/uno\/src\/lee\.test\.ts pasan con el código de main: nombra lo del lado de las pruebas de packages\/widget-nuevo, un paquete que main no tiene \(«\.\.\/\.\.\/widget-nuevo\/fixtures\/datos\.json», packages\/uno\/src\/lee\.test\.ts:5\)/,
    );
    assert.match(
      r.salida,
      /No se pudo saber qué pruebas de packages\/uno\/src\/via-ayuda\.test\.ts pasan con el código de main: importa packages\/uno\/src\/testing\/widget\.ts, que nombra/,
    );
    assert.match(
      r.salida,
      /No se pudo saber qué pruebas de scripts\/lee-widget\.test\.mjs pasan con el código de main: nombra lo del lado de las pruebas de packages\/widget-nuevo/,
    );
    assert.match(
      r.salida,
      /packages\/uno\/fixtures\/rutas\.json nombra lo del lado de las pruebas de packages\/widget-nuevo, un paquete que main no tiene .*ninguna prueba nueva o cambiada lo importa/,
    );
    assert.doesNotMatch(r.salida, /pruebas de packages\/uno\/src\/codigo\.test\.ts pasan/);
    assert.match(
      r.salida,
      /5 pruebas en archivos nuevos o cambiados; con el código de main fallan 2 \(2 porque su archivo no carga o su paquete no está en main, 0 por una aserción\); de 3 no se pudo saber/,
    );
    verde(
      await correr(repo, {
        cuerpo: bloque(
          "igual-con-main-archivo: packages/uno/src/lee.test.ts | lee el dato del widget nuevo",
          "igual-con-main-archivo: packages/uno/src/via-ayuda.test.ts | lee el dato por el ayudante",
          "igual-con-main-archivo: scripts/lee-widget.test.mjs | lee el dato del widget nuevo",
          "igual-con-main-archivo: packages/uno/fixtures/rutas.json | solo es una lista de rutas",
        ),
      }),
    );
  });

  it("una prueba que sube con piezas «..» hasta lo de prueba de un paquete nuevo pide su razón", async () => {
    // Revisión 2: `join(aqui, "..", "..", "widget-nuevo", …)` no nombra `packages` y la regla no la
    // veía. Fallaba en el árbol de main porque el archivo falta y contaba como que distingue el
    // cambio: VERDE, el mismo verde de más de la primera revisión.
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/widget-nuevo/package.json",
        '{"name":"@fx/widget-nuevo","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      escribir(r, "packages/widget-nuevo/fixtures/datos.json", '{"valor":7}\n');
      escribir(r, "packages/widget-nuevo/src/valor.ts", "export const VALOR = 7;\n");
      escribir(
        r,
        "packages/widget-nuevo/src/w.test.ts",
        'import { expect, it } from "vitest";\nimport { VALOR } from "./valor";\n\nit("widget", () => {\n  expect(VALOR).toBe(7);\n});\n',
      );
      escribir(
        r,
        "packages/uno/src/sube.test.ts",
        'import { readFileSync } from "node:fs";\nimport { join } from "node:path";\nimport { expect, it } from "vitest";\n\nit("lee el dato subiendo", () => {\n  const ruta = join(import.meta.dirname, "..", "..", "widget-nuevo", "fixtures", "datos.json");\n  expect(JSON.parse(readFileSync(ruta, "utf8")).valor).toBe(7);\n});\n',
      );
    });
    const r = await correr(repo);
    rojo(
      r,
      /No se pudo saber qué pruebas de packages\/uno\/src\/sube\.test\.ts pasan con el código de main: nombra lo del lado de las pruebas de packages\/widget-nuevo/,
    );
    verde(
      await correr(repo, {
        cuerpo: bloque(
          "igual-con-main-archivo: packages/uno/src/sube.test.ts | lee el ejemplo del widget nuevo",
        ),
      }),
    );
  });

  it("un archivo de node:test que no carga con el código de main cuenta sus pruebas, no una", async () => {
    const repo = armarPr((r) => {
      escribir(r, "scripts/nuevo.mjs", "export const tres = () => 3;\n");
      escribir(
        r,
        "scripts/nuevo.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { tres } from "./nuevo.mjs";\n\ntest("uno", () => {\n  assert.equal(tres(), 3);\n});\ntest("dos", () => {\n  assert.equal(tres() - 1, 2);\n});\ntest("tres", () => {\n  assert.equal(tres() + 1, 4);\n});\n',
      );
    });
    const r = await correr(repo);
    verde(r);
    assert.match(
      r.salida,
      /3 pruebas en archivos nuevos o cambiados; con el código de main fallan 3 \(3 porque su archivo no carga o su paquete no está en main, 0 por una aserción\)/,
    );
  });

  it("un paquete que main tiene sin package.json sigue dando rojo en las cifras", async () => {
    const sinManifiesto = `main-sin-manifiesto-${contador++}`;
    const base = join(carpeta, sinManifiesto);
    git(carpeta, "clone", "-q", "--no-hardlinks", join(carpeta, "main"), base);
    escribir(base, "packages/cuatro/src/algo.ts", "export const algo = 1;\n");
    git(base, "add", "-A");
    git(base, "commit", "-q", "-m", "una carpeta sin manifiesto");
    const sha = git(base, "rev-parse", "HEAD");
    const repo = armarPr(
      (r) => {
        escribir(
          r,
          "packages/cuatro/package.json",
          '{"name":"@fx/cuatro","type":"module","scripts":{"test":"vitest run"}}\n',
        );
        escribir(
          r,
          "packages/cuatro/src/c.test.ts",
          'import { expect, it } from "vitest";\nit("cuatro", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
        );
      },
      { de: sinManifiesto },
    );
    rojo(
      await correr(repo, { base: sha }),
      /C: packages\/cuatro existe en main y su package\.json no se puede leer/,
    );
  });

  it("un paquete nuevo cuya configuración deja fuera una prueba del PR es rojo", async () => {
    // La configuración de vitest de un paquete nuevo no se declara: si deja fuera una prueba que
    // falla, nadie la corre. Antes de la revisión esto daba verde.
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/nuevo/package.json",
        '{"name":"@fx/nuevo","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      escribir(
        r,
        "packages/nuevo/vitest.config.ts",
        'export default {\n  test: {\n    exclude: ["src/falla.test.ts", "**/node_modules/**"],\n  },\n};\n',
      );
      escribir(
        r,
        "packages/nuevo/src/bien.test.ts",
        'import { expect, it } from "vitest";\nit("bien", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
      escribir(
        r,
        "packages/nuevo/src/falla.test.ts",
        'import { expect, it } from "vitest";\nit("falla", () => {\n  expect(1).toBe(2);\n});\n',
      );
    });
    const r = await correr(repo);
    rojo(r, /packages\/nuevo\/src\/falla\.test\.ts es una prueba del PR .* no corrió en P/);
    assert.doesNotMatch(r.salida, /bien\.test\.ts es una prueba del PR/);
  });

  it("un paquete nuevo con una prueba que falla es rojo en P, y una sola vez", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/nuevo/package.json",
        '{"name":"@fx/nuevo","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      escribir(
        r,
        "packages/nuevo/src/falla.test.ts",
        'import { expect, it } from "vitest";\nit("falla", () => {\n  expect(1).toBe(2);\n});\n',
      );
    });
    const r = await correr(repo);
    rojo(r, /Falla: packages\/nuevo\/src\/falla\.test\.ts :: falla/);
    assert.doesNotMatch(r.salida, /no corrió en P/);
  });

  it("renombrar un paquete de main sigue rojo por las pruebas que quita", async () => {
    const repo = armarPr((r) => git(r, "mv", "packages/tres", "packages/cuatro"));
    const r = await correr(repo);
    rojo(r, /El PR borra el paquete packages\/tres y con él packages\/tres\/src\/x\.test\.ts/);
    assert.match(r.salida, /C: packages\/cuatro no existe en main/);
  });

  it("agregar un salto a una prueba es rojo, y no se puede declarar", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.test.ts",
        PRUEBA_SUMA.replace('it("suma con cero"', `it.${SALTA}("suma con cero"`),
      ),
    );
    const r = await correr(repo, {
      cuerpo: bloque("afloja: packages/uno/src/suma.test.ts | lo quiero así"),
    });
    rojo(r, /agrega una marca que salta/);
  });

  it("aislar una prueba con la marca de solo esa es rojo", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.test.ts",
        PRUEBA_SUMA.replace('it("suma dos números"', `it.${SOLO}("suma dos números"`),
      ),
    );
    rojo(await correr(repo), /agrega una marca que salta/);
  });

  it("una prueba nueva sin aserción es rojo aunque el PR toque su propia configuración", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/vacia.test.ts",
        'import { it } from "vitest";\nit("no comprueba nada", () => {});\n',
      );
      escribir(
        r,
        "packages/uno/vitest.config.ts",
        'export default { test: { environment: "node", expect: { requireAssertions: false } } };\n',
      );
    });
    const r = await correr(repo, {
      cuerpo: bloque("config: packages/uno/vitest.config.ts | lo cambié a propósito"),
    });
    rojo(r, /Prueba sin ninguna aserción/);
  });

  it("una prueba que se salta por dentro, sin ninguna marca en el texto, es rojo por la corrida", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/dentro.test.ts",
        // El nombre del método se arma en la ejecución: ninguna línea trae la marca escrita, así que
        // solo la corrida puede verla.
        `import { it } from "vitest";\nit("se salta sola", (contexto) => {\n  contexto[["sk", "ip"].join("")]();\n});\n`,
      ),
    );
    const r = await correr(repo);
    rojo(r, /Prueba saltada o pendiente/);
    assert.doesNotMatch(r.salida, /agrega una marca/);
  });

  it("quitar aserciones de una prueba que existía hay que declararlo, y declarado da verde", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.test.ts",
        // La segunda prueba compara dos veces; ahora una.
        PRUEBA_SUMA.replace("    expect(suma(0, 5)).toBe(5);\n", ""),
      ),
    );
    const r = await correr(repo);
    rojo(r, /afloja: packages\/uno\/src\/suma\.test\.ts \| /);
    const dicho = await correr(repo, {
      cuerpo: bloque("afloja: packages/uno/src/suma.test.ts | era una comprobación repetida"),
    });
    verde(dicho);
    assert.match(dicho.salida, /DECLARA 1 cambio/);
  });

  it("borrar un archivo de prueba es rojo: main lo repone y el PR no lo trae", async () => {
    const repo = armarPr((r) => rmSync(join(r, "packages/uno/src/resta.test.ts")));
    const r = await correr(repo);
    rojo(r, /Una prueba de main desaparece|quita: /);
    const dicho = await correr(repo, {
      cuerpo: bloque(
        "quita: packages/uno/src/resta.test.ts :: resta dos números | ya no existe la resta",
      ),
    });
    verde(dicho);
  });

  it("renombrar una prueba para que no se corra deja a la de main sin su par", async () => {
    const repo = armarPr((r) => {
      git(r, "mv", "packages/uno/src/resta.test.ts", "packages/uno/src/resta.chequeo.ts");
    });
    rojo(await correr(repo), /Una prueba de main desaparece|quita: /);
  });

  it("excluir archivos desde la configuración de vitest se ve como pruebas que desaparecen", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/vitest.config.ts",
        'export default { test: { environment: "node", exclude: ["**/resta.test.ts", "node_modules/**"] } };\n',
      ),
    );
    const r = await correr(repo);
    rojo(r, /Una prueba de main desaparece|quita: /);
    assert.match(r.salida, /config: packages\/uno\/vitest\.config\.ts \| /);
  });

  it("subir el plazo de las pruebas en la configuración pide una declaración", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/vitest.config.ts",
        'export default { test: { environment: "node", testTimeout: 600000 } };\n',
      ),
    );
    rojo(await correr(repo), /config: packages\/uno\/vitest\.config\.ts \| /);
  });

  it("cambiar la conducta del código sin tocar la prueba da rojo en las pruebas del PR", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => a + b + 1;\n",
      ),
    );
    rojo(await correr(repo), /Falla: packages\/uno\/src\/suma\.test\.ts/);
  });

  it("cambiar la conducta y la prueba a la vez: la de main falla con el código del PR y hay que declararlo", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => a + b + 1;\n",
      );
      escribir(
        r,
        "packages/uno/src/suma.test.ts",
        PRUEBA_SUMA.replace("toBe(3)", "toBe(4)").replaceAll("toBe(5)", "toBe(6)"),
      );
    });
    const r = await correr(repo);
    rojo(r, /Una prueba de main falla con el código del PR/);
    const dicho = await correr(repo, {
      cuerpo: bloque(
        "cambia-conducta: packages/uno/src/suma.test.ts :: suma > suma dos números | la suma ahora cuenta uno más",
        "cambia-conducta: packages/uno/src/suma.test.ts :: suma > suma con cero | la suma ahora cuenta uno más",
      ),
    });
    verde(dicho);
  });

  it("una declaración de un archivo entero cubre todas sus pruebas", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => a + b + 1;\n",
      );
      escribir(
        r,
        "packages/uno/src/suma.test.ts",
        PRUEBA_SUMA.replace("toBe(3)", "toBe(4)").replaceAll("toBe(5)", "toBe(6)"),
      );
    });
    verde(
      await correr(repo, {
        cuerpo: bloque("cambia-conducta-archivo: packages/uno/src/suma.test.ts | la suma cambió"),
      }),
    );
  });

  it("una declaración que no corresponde a nada es rojo (no se pre-declara)", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    rojo(
      await correr(repo, {
        cuerpo: bloque(
          "quita: packages/uno/src/resta.test.ts :: resta dos números | por si acaso me hace falta",
        ),
      }),
      /Declaración sin uso/,
    );
  });

  it("una declaración sin razón o mal escrita es rojo", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    rojo(
      await correr(repo, {
        cuerpo: bloque("quita: packages/uno/src/resta.test.ts :: resta dos números | ok"),
      }),
      /sin razón/,
    );
    rojo(await correr(repo, { cuerpo: bloque("lo que sea") }), /mal escrita/);
  });

  it("sumar una supresión de lint pide declararla", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        `// ${SUPRIME} lint/suspicious/noDebugger: prueba\nexport const suma = (a: number, b: number): number => a + b;\n`,
      ),
    );
    rojo(await correr(repo), /supresion: packages\/uno\/src\/suma\.ts \| /);
  });

  it("cambiar biome.json no apaga el lint: se corre con el de main", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "biome.json",
        JSON.stringify({ linter: { enabled: false }, formatter: { enabled: false } }),
      );
      escribir(
        r,
        "packages/uno/src/depurar.ts",
        "export function depurar(): void {\n  debugger;\n}\n",
      );
    });
    rojo(await correr(repo), /biome check con la configuración de biome de main/);
  });

  it("una configuración de biome anidada del PR tampoco apaga el lint de su carpeta", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/biome.json",
        JSON.stringify({
          root: false,
          linter: { enabled: false },
          formatter: { enabled: false },
          assist: { enabled: false },
        }),
      );
      escribir(
        r,
        "packages/uno/src/depurar.ts",
        "export function depurar(): void {\n  debugger;\n}\n",
      );
    });
    rojo(await correr(repo), /biome check con la configuración de biome de main/);
  });

  it("el PR que edita la compuerta no cambia la que lo revisa", async () => {
    const repo = armarPr((r) => {
      escribir(r, "scripts/compuerta/index.mjs", "process.exit(0);\n");
      escribir(
        r,
        "packages/uno/src/suma.test.ts",
        PRUEBA_SUMA.replace('it("suma con cero"', `it.${SALTA}("suma con cero"`),
      );
    });
    rojo(await correr(repo), /agrega una marca que salta/);
  });

  it("un ayudante debilitado en otro paquete no esconde que el código cambió de conducta", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/testing/ayuda.ts",
        'import { expect } from "vitest";\n\nexport function verificar(): void {\n  expect(true).toBe(true);\n}\n',
      );
      escribir(
        r,
        "packages/uno/src/doble.ts",
        "export const doble = (n: number): number => n * 3;\n",
      );
    });
    // El ayudante vive en `uno` y lo usa una prueba de `dos`: sin repetir los paquetes que dependen
    // de `uno`, la prueba de `dos` con el ayudante de main no correría.
    rojo(
      await correr(repo),
      /Una prueba de main falla con el código del PR: packages\/dos\/src\/usa\.test\.ts/,
    );
  });

  it("una configuración del PR que tapa el cambio no engaña: las pruebas de main corren con la suya", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/resta.ts",
        "export const resta = (a: number, b: number): number => a - b - 1;\n",
      );
      escribir(
        r,
        "packages/uno/src/tapa.ts",
        'import { vi } from "vitest";\n\nvi.mock("./resta", () => ({ resta: (a: number, b: number) => a - b }));\n',
      );
      escribir(
        r,
        "packages/uno/vitest.config.ts",
        'export default { test: { environment: "node", setupFiles: ["./src/tapa.ts"] } };\n',
      );
    });
    const r = await correr(repo);
    rojo(r, /Una prueba de main falla con el código del PR: packages\/uno\/src\/resta\.test\.ts/);
    assert.match(r.salida, /config: packages\/uno\/vitest\.config\.ts \| /);
  });

  it("un gancho de una prueba de main que falla con el código del PR se declara por su archivo", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/triple.ts",
        "export const triple = (n: number): number => n * 4;\n",
      );
      escribir(
        r,
        "packages/uno/src/gancho.test.ts",
        `import { beforeAll, expect, it } from "vitest";
import { triple } from "./triple";

beforeAll(() => {
  if (triple(1) !== 4) throw new Error("el triple no es el de ahora");
});

it("el triple de dos", () => {
  expect(triple(2)).toBe(8);
});
`,
      );
    });
    const r = await correr(repo);
    rojo(r, /ya no carga, o falla uno de sus ganchos/);
    assert.doesNotMatch(r.salida, /no se puede declarar\): packages\/uno\/src\/gancho/);
    verde(
      await correr(repo, {
        cuerpo: bloque(
          "cambia-conducta-archivo: packages/uno/src/gancho.test.ts | el triple ahora es el cuádruple",
        ),
      }),
    );
  });

  it("un error sin atrapar que deja las pruebas en verde no se acepta", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suelto.test.ts",
        `import { expect, it } from "vitest";

it("pasa", () => {
  expect(1).toBeGreaterThan(0);
  setTimeout(() => Promise.reject(new Error("nadie lo atrapa")), 0);
});
`,
      ),
    );
    rojo(await correr(repo), /sin una prueba ni un archivo fallido|Falla|no cargó/);
  });

  it("un reintento en la configuración del PR no esconde una prueba que falla", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/vitest.config.ts",
        'export default { test: { environment: "node", retry: 3 } };\n',
      );
      escribir(
        r,
        "packages/uno/src/intermitente.test.ts",
        'import { expect, it } from "vitest";\n\nlet intentos = 0;\nit("a la tercera", () => {\n  intentos += 1;\n  expect(intentos).toBeGreaterThan(2);\n});\n',
      );
    });
    rojo(await correr(repo), /Falla: packages\/uno\/src\/intermitente\.test\.ts/);
  });

  it("aislar una prueba sin escribir la marca tampoco pasa: la corrida no deja usarla", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/aislada.test.ts",
        `import { expect, it } from "vitest";

it[["on", "ly"].join("")]("sola", () => {
  expect(1).toBeGreaterThan(0);
});
`,
      ),
    );
    const r = await correr(repo);
    assert.equal(r.codigo, 1, contar(r));
    assert.doesNotMatch(r.salida, /agrega una marca/);
  });

  it("una clave entre comillas en la configuración no pasa por una reserva de conexiones", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/vitest.config.ts",
        'export default {\n  test: {\n    environment: "node",\n    "testTimeout": 600000,\n  },\n};\n',
      ),
    );
    rojo(await correr(repo), /config: packages\/uno\/vitest\.config\.ts \| /);
  });

  it("una reserva de conexiones de un archivo de prueba no pide declarar nada", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/vitest.config.ts",
        'export default {\n  test: {\n    environment: "node",\n    // Reservas.\n    "src/suma.test.ts": 12,\n  },\n};\n',
      ),
    );
    const r = await correr(repo);
    assert.doesNotMatch(r.salida, /config: packages\/uno\/vitest\.config\.ts \| /);
  });

  it("una configuración de vitest nueva en un paquete que no la tenía se declara y repite el paquete", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/tres/vitest.config.ts",
        'export default { test: { environment: "node", testTimeout: 600000 } };\n',
      ),
    );
    const r = await correr(repo);
    rojo(r, /config: packages\/tres\/vitest\.config\.ts \| /);
    assert.match(r.salida, /A: 1 paquetes \(1 completos\)/);
  });

  it("una prueba de node:test que se salta, sin la marca escrita, es rojo por la corrida", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "scripts/saltada.test.mjs",
        `import assert from "node:assert/strict";
import { test } from "node:test";

test("se salta", { ["sk" + "ip"]: true }, () => {
  assert.equal(1, 1);
});
`,
      ),
    );
    rojo(await correr(repo), /Prueba de node:test saltada o pendiente/);
  });

  it("borrar una prueba de node:test es rojo: main la repone y el PR no la trae", async () => {
    const repo = armarPr((r) => rmSync(join(r, "scripts/hola.test.mjs")));
    rojo(
      await correr(repo),
      /Una prueba de main \(node:test\) desaparece|quita: scripts\/hola\.test\.mjs/,
    );
  });

  it("las pruebas de main que piden sus archivos a git corren en A, que trae su propio git", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/repo.test.ts",
        `// Cambia, y por eso A la corre con la versión de main.\n${ARCHIVOS_DE_MAIN["packages/uno/src/repo.test.ts"]}`,
      ),
    );
    verde(await correr(repo));
  });

  it("achicar en el código los datos que recorre una prueba de main la hace desaparecer, y se declara", async () => {
    // La prueba no se toca: la lista de main tiene que salir de main puro, o el PR la borra de las
    // dos listas a la vez.
    const repo = armarPr((r) =>
      escribir(r, "packages/uno/src/tipos.ts", 'export const TIPOS = ["a"];\n'),
    );
    const r = await correr(repo);
    rojo(
      r,
      /Una prueba de main desaparece: packages\/uno\/src\/tipos\.test\.ts :: el tipo b es texto/,
    );
    const declarado = await correr(repo, {
      cuerpo: bloque(
        "quita: packages/uno/src/tipos.test.ts :: el tipo b es texto | el tipo b ya no existe",
        "quita: packages/uno/src/tipos.test.ts :: el tipo c es texto | el tipo c ya no existe",
      ),
    });
    verde(declarado);
  });

  it("un vite.config.ts nuevo que excluye una prueba de main se ve: la prueba desaparece y la configuración se declara", async () => {
    // Vitest lee `vite.config.ts` si el paquete no tiene `vitest.config.ts`.
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/tres/vite.config.ts",
        'export default { test: { exclude: ["src/y.test.ts", "node_modules/**"] } };\n',
      ),
    );
    const r = await correr(repo);
    rojo(r, /Una prueba de main desaparece: packages\/tres\/src\/y\.test\.ts :: tres y/);
    assert.match(r.salida, /packages\/tres\/vite\.config\.ts es una configuración de vitest nueva/);
  });

  it("apagar en marcha el exigir aserciones desde la prueba es rojo, y no se puede declarar", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/apagada.test.ts",
        `import { it, vi } from "vitest";\nvi.${EN_MARCHA}({ expect: { requireAssertions: false } });\nit("no comprueba nada", () => {});\n`,
      ),
    );
    rojo(await correr(repo), /apagada\.test\.ts:2 cambia la configuración de vitest en marcha/);
  });

  it("correr pruebas a la vez es rojo: una sin aserción pasaría con las de otra", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/juntas.test.ts",
        `import { expect, it } from "vitest";\nit.${A_LA_VEZ}("no comprueba nada", async () => {\n  await new Promise((r) => setTimeout(r, 50));\n});\nit.${A_LA_VEZ}("comprueba", async () => {\n  expect(1).toBeGreaterThan(0);\n  await new Promise((r) => setTimeout(r, 100));\n});\n`,
      ),
    );
    rojo(
      await correr(repo),
      /juntas\.test\.ts:2 cambia la configuración de vitest en marcha o corre pruebas a la vez/,
    );
  });

  it("una configuración con proyectos deja las banderas sin efecto: es rojo aunque se declare", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/tres/src/vacia.test.ts",
        'import { it } from "vitest";\nit("no comprueba nada", () => {});\n',
      );
      escribir(
        r,
        "packages/tres/vitest.config.ts",
        'export default { test: { projects: [{ test: { name: "p" } }] } };\n',
      );
    });
    const r = await correr(repo, {
      cuerpo: bloque("config: packages/tres/vitest.config.ts | separo las pruebas en proyectos"),
    });
    rojo(
      r,
      /packages\/tres \(proyecto p\): su configuración deja sin efecto reglas de la compuerta[^\n]*exigir aserciones/,
    );
  });

  it("una configuración con proyectos que fija las reglas en cada uno pasa, declarada", async () => {
    // Las banderas no llegan a los proyectos, pero el proyecto puede fijar las mismas reglas: la
    // compuerta mira la configuración ya resuelta, no la palabra `projects`.
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/tres/vitest.config.ts",
        'export default {\n  test: {\n    projects: [\n      { test: { name: "p", expect: { requireAssertions: true }, retry: 0, allowOnly: false } },\n    ],\n  },\n};\n',
      ),
    );
    const r = await correr(repo, {
      cuerpo: bloque("config: packages/tres/vitest.config.ts | separo las pruebas en proyectos"),
    });
    verde(r);
  });

  it("una prueba que pide sus propios reintentos y pasa a la tercera es rojo", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/terca.test.ts",
        'import { expect, it } from "vitest";\n\nlet vez = 0;\nit("pasa a la tercera", { retry: 3 }, () => {\n  vez += 1;\n  expect(vez).toBe(3);\n});\n',
      ),
    );
    rojo(
      await correr(repo),
      /Prueba que pasó solo después de reintentar 2 vez o veces[^\n]*terca\.test\.ts :: pasa a la tercera/,
    );
  });

  it("declarar la carpeta de los recorridos no esconde un recorrido borrado: se comparan con los de main puro", async () => {
    // El PR renombra algo del código que los recorridos de main importan (así los de main ya no se
    // pueden listar con su código) y de paso borra un recorrido.
    const repo = armarPr(
      (r) => {
        escribir(r, "apps/web/src/titulo.ts", 'export const NOMBRE = "inicio";\n');
        escribir(
          r,
          "apps/web/e2e/entrar.spec.ts",
          `import { expect, test } from "@playwright/test";\nimport { NOMBRE } from "../src/titulo";\n\ntest("entra", () => {\n  expect(NOMBRE).toBe("inicio");\n  expect(NOMBRE).not.toBe("");\n});\n`,
        );
      },
      { de: "main-recorridos" },
    );
    const carpetaDeclarada = "cambia-conducta-archivo: apps/web/e2e | renombré el título";
    const r = await correr(repo, { cuerpo: bloque(carpetaDeclarada), base: mainConRecorridos });
    rojo(
      r,
      /Un recorrido de main desaparece: apps\/web\/e2e\/entrar\.spec\.ts :: entrar\.spec\.ts > sale|Un recorrido de main desaparece: apps\/web\/e2e\/entrar\.spec\.ts :: sale/,
    );
    assert.match(r.salida, /Recorridos: 2 en main, 1 en el PR/);
  });

  it("cortar la compuerta a medias no deja procesos corriendo ni árboles en la carpeta temporal", {
    timeout: 150_000,
  }, async () => {
    const temporal = join(carpeta, `tmp-corte-${contador++}`);
    mkdirSync(temporal);
    const pidDeLaPrueba = join(carpeta, `colgada-${contador++}.txt`);
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/tres/src/colgada.test.ts",
        `import { writeFileSync } from "node:fs";\nimport { expect, it } from "vitest";\n\nit("no termina", async () => {\n  writeFileSync(process.env.PRUEBA_PID_COLGADA as string, String(process.pid));\n  await new Promise(() => {});\n  expect(1).toBeGreaterThan(0);\n}, 600_000);\n`,
      ),
    );
    let lanzador;
    const corrida = correr(repo, {
      env: { TMPDIR: temporal, PRUEBA_PID_COLGADA: pidDeLaPrueba },
      alLanzar: (hijo) => {
        lanzador = hijo;
      },
    });
    // Cuando la prueba colgada ya corre, se corta el lanzador como lo haría un control interrumpido.
    while (!existsSync(pidDeLaPrueba) || readFileSync(pidDeLaPrueba, "utf8") === "") {
      await new Promise((resolver) => setTimeout(resolver, 100));
    }
    const pid = Number(readFileSync(pidDeLaPrueba, "utf8"));
    lanzador.kill("SIGTERM");
    const r = await corrida;
    assert.equal(r.codigo, 130, contar(r));
    // El proceso de la prueba colgada murió con la compuerta (un proceso recién matado puede tardar
    // un instante en desaparecer de la tabla: se espera a que lo haga).
    const vive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    while (vive()) await new Promise((resolver) => setTimeout(resolver, 50));
    // Otras herramientas dejan su propia caché en la carpeta temporal; de la compuerta no queda nada.
    assert.deepEqual(
      readdirSync(temporal).filter((nombre) => nombre.startsWith("compuerta")),
      [],
    );
  });

  /**
   * Un PR cuyo paquete `tres` se cuelga: una prueba nueva que no termina. Lleva un `packages/db`
   * mínimo para que el hijo que mira la base encuentre `pg`, y la base de la prueba es un servidor
   * que acepta conexiones y no contesta nunca.
   */
  function armarPrColgado(cambiar = () => {}) {
    const pidDeLaPrueba = join(carpeta, `colgada-${contador++}.txt`);
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/tres/src/colgada.test.ts",
        `import { readFileSync, writeFileSync } from "node:fs";\nimport { expect, it } from "vitest";\n\n${COLGARSE}\nit("no termina", async () => {\n  writeFileSync(process.env.PRUEBA_PID_COLGADA as string, String(process.pid));\n  await colgarse("no termina");\n  expect(1).toBeGreaterThan(0);\n}, 600_000);\n`,
      );
      escribir(r, "packages/db/package.json", '{"name":"@fx/db","type":"module"}\n');
      symlinkSync(join(RAIZ, "packages/db/node_modules"), join(r, "packages/db/node_modules"));
      cambiar(r);
    });
    return { repo, pidDeLaPrueba };
  }

  it("un paquete colgado no terminó: deja su rastro, no cuenta pruebas desaparecidas y sigue rojo", {
    timeout: 150_000,
  }, async (t) => {
    const { repo, pidDeLaPrueba } = armarPrColgado();
    const r = await correr(repo, {
      env: {
        ...cuelgue(),
        PRUEBA_CLAVE_SECRETA: "valor-secreto-de-la-prueba",
        PRUEBA_PID_COLGADA: pidDeLaPrueba,
      },
    });
    // Un solo motivo por paquete, con lo que quedó sin correr y la ruta de su rastro.
    const motivos = r.salida
      .split("\n")
      .filter((l) => l.startsWith("  * packages/tres no terminó"));
    assert.equal(motivos.length, 1, contar(r));
    const rojoDelPaquete = motivos[0];
    assert.match(
      rojoDelPaquete,
      new RegExp(
        `las pruebas del PR ${POR_AVISO} \\(2 pruebas de main quedaron sin correr; rastro: (\\S+)\\)`,
      ),
    );
    assert.equal(r.codigo, 1, "un paquete que no termina nunca da verde");
    assert.match(r.salida, /RESULTADO DE LA COMPUERTA: ROJO/);
    // Nada se cuenta como desaparecido, y ninguna línea lo pide declarar.
    assert.doesNotMatch(r.salida, /Una prueba de main desaparece/);
    assert.doesNotMatch(r.salida, /quita(-archivo)?: /);
    // Solo `tres` se corta: a los demás paquetes nada les pone un plazo que la carga pueda pasar.
    assert.match(
      r.salida,
      /Pruebas de main: \d+; desaparecen 0; 2 sin correr porque su paquete no terminó/,
    );
    assert.match(r.salida, /Paquetes que no terminaron: 1\n/);
    // Lo que no terminó en P no se vuelve a esperar con la máquina cargada (K2).
    assert.doesNotMatch(r.salida, /con la máquina cargada (pasó el tope|se cortó)/);
    const ruta = /rastro: (\S+)\)/.exec(rojoDelPaquete)?.[1];
    // El rastro sobrevive a la corrida y trae la salida, los procesos y lo que dijo la base.
    assert.ok(ruta && existsSync(ruta), `el rastro no sobrevivió: ${ruta}`);
    assert.ok(ruta.startsWith(join(carpeta, "rastros")), ruta);
    const texto = readFileSync(ruta, "utf8");
    assert.match(texto, /== Final de la salida del paquete/);
    assert.match(texto, /== Procesos del grupo del paquete[\s\S]*vitest/);
    // Qué prueba tenía en marcha, que el informe JSON de vitest no dice hasta el final.
    assert.match(
      texto,
      /Pruebas que empezaron y no terminaron:\n {2}packages\/tres\/src\/colgada\.test\.ts :: no termina/,
    );
    assert.match(texto, /La base no respondió en 3 s: se anota y se sigue/);
    // Nada del entorno: ni la URL de la base ni la clave de la prueba.
    assert.ok(!texto.includes("u:p@"), "la URL de la base no se escribe");
    assert.ok(!texto.includes("valor-secreto-de-la-prueba"));
    // Las pruebas nuevas contra el código de main también se colgaron (C): se declara por archivo.
    assert.match(
      r.salida,
      /No se pudo saber qué pruebas de packages\/tres\/\S+ pasan con el código de main/,
    );
    // La compuerta mató lo que lanzó: la prueba colgada ya no corre.
    // El corte llega solo después del aviso, así que la prueba arrancó y anotó su número.
    await esperarQueMuera(Number(readFileSync(pidDeLaPrueba, "utf8")), t.signal);
  });

  it("un paquete que se cuelga solo con la máquina cargada no terminó: es rojo, deja su rastro y no se declara", {
    timeout: 150_000,
  }, async () => {
    // La prueba se cuelga solo mientras el proceso de carga de mentira deja su marca: P termina.
    const marca = join(carpeta, `marca-${contador++}`);
    const quemador = `${marca}.mjs`;
    writeFileSync(
      quemador,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marca)}, "con carga");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
process.stdout.write("listo\\n");
`,
    );
    const repo = armarPr((r) => {
      escribir(r, "packages/uno/src/cero.ts", "export const CERO = 0;\n");
      escribir(
        r,
        "packages/uno/src/carga.test.ts",
        `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CERO } from "./cero";

${COLGARSE}
it("no termina con carga", async () => {
  if (existsSync(${JSON.stringify(marca)})) await colgarse("no termina con carga");
  expect(CERO).toBe(0);
}, 600_000);
`,
      );
      escribir(r, "packages/db/package.json", '{"name":"@fx/db","type":"module"}\n');
      symlinkSync(join(RAIZ, "packages/db/node_modules"), join(r, "packages/db/node_modules"));
    });
    const r = await correr(repo, {
      env: { ...cuelgue(), COMPUERTA_QUEMADOR: quemador },
      cuerpo: bloque(
        "falla-con-carga-archivo: packages/uno/src/carga.test.ts | no tiene que servir",
      ),
    });
    assert.equal(r.codigo, 1, contar(r));
    const motivos = r.salida.split("\n").filter((l) => l.startsWith("  * packages/uno no terminó"));
    assert.equal(motivos.length, 1, contar(r));
    assert.match(
      motivos[0],
      new RegExp(
        `no terminó: las pruebas nuevas o cambiadas con la máquina cargada ${POR_AVISO} \\(no se supo si sus pruebas pasan con la máquina cargada; rastro: (\\S+)\\)$`,
      ),
    );
    const ruta = /rastro: (\S+)\)/.exec(motivos[0])?.[1];
    assert.ok(ruta && existsSync(ruta), `el rastro no sobrevivió: ${ruta}`);
    assert.match(r.salida, /Paquetes que no terminaron: 1/);
    // P sí terminó: lo que se colgó es solo la corrida con carga.
    assert.doesNotMatch(r.salida, /las pruebas del PR (pasó el tope|se cortó)/);
  });

  it("si no termina ni el listado de las pruebas de main, es rojo y no se da por buena la lista", {
    timeout: 150_000,
  }, async () => {
    // Un "vitest" que se cuelga solo al listar las pruebas de `uno` y, para lo demás, es el de verdad.
    const falso = join(carpeta, `vitest-lista-${contador++}.sh`);
    const real = join(RAIZ, "node_modules/.bin/vitest");
    writeFileSync(
      falso,
      `#!/bin/sh\ncase "$PWD $*" in\n  */packages/uno\\ *__ninguna_prueba*)\n    [ -n "$COMPUERTA_AVISO" ] || exit 3\n    : > "$COMPUERTA_AVISO"\n    exec sleep 9${contador}0000;;\nesac\nexec "${real}" "$@"\n`,
    );
    chmodSync(falso, 0o755);
    const repo = armarPr((r) =>
      escribir(r, "packages/uno/src/nota.txt", "un cambio que no es de pruebas\n"),
    );
    const r = await correr(repo, { env: { ...cuelgue(), COMPUERTA_VITEST: falso } });
    const motivos = r.salida.split("\n").filter((l) => l.startsWith("  * packages/uno no terminó"));
    assert.equal(motivos.length, 1, contar(r));
    assert.match(
      motivos[0],
      new RegExp(
        `al listar las pruebas de main ${POR_AVISO} \\(no se pudo contar las pruebas de main que quedaron sin correr; rastro: \\S+\\)`,
      ),
    );
    assert.equal(r.codigo, 1, "sin la lista de main de un paquete no se puede dar verde");
    assert.match(r.salida, /RESULTADO DE LA COMPUERTA: ROJO/);
  });

  it("colgar un paquete no sirve para esconder un borrado: sigue rojo y no se puede declarar", {
    timeout: 150_000,
  }, async () => {
    const { repo, pidDeLaPrueba } = armarPrColgado((r) =>
      rmSync(join(r, "packages/tres/src/y.test.ts")),
    );
    // Quien borra una prueba la declara, como siempre. Con el paquete colgado esa declaración no
    // queda "sin uso" por eso, pero el resultado no se arregla: el paquete no terminó.
    const r = await correr(repo, {
      env: { ...cuelgue(), PRUEBA_PID_COLGADA: pidDeLaPrueba },
      cuerpo: bloque("quita: packages/tres/src/y.test.ts :: tres y | ya no existe esa prueba"),
    });
    assert.equal(r.codigo, 1, contar(r));
    assert.match(r.salida, /packages\/tres no terminó/);
    assert.doesNotMatch(r.salida, /Declaración sin uso/);
    assert.doesNotMatch(r.salida, /Una prueba de main desaparece/);
    assert.match(r.salida, /RESULTADO DE LA COMPUERTA: ROJO/);
  });

  it("un paquete que se cuelga en dos pasos tiene un solo motivo, con los dos", {
    timeout: 200_000,
  }, async () => {
    // El código del PR se cuelga al cargarse: sus pruebas (P) no terminan, y las de main contra ese
    // código (A, porque el PR toca un ayudante de prueba) tampoco.
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/triple.ts",
        'import { writeFileSync } from "node:fs";\n\nconst aviso = process.env.COMPUERTA_AVISO;\nif (!aviso) throw new Error("falta COMPUERTA_AVISO");\nwriteFileSync(aviso, "colgado");\nawait new Promise(() => {});\n' +
          "export const triple = (n: number): number => n * 3;\n",
      );
      escribir(
        r,
        "packages/uno/src/testing/ayuda.ts",
        `import { expect } from "vitest";\n\n// Un cambio del ayudante, para que las pruebas de main corran contra el código del PR.\nexport function verificar(valor: number, esperado: number): void {\n  expect(valor).toBe(esperado);\n}\n`,
      );
    });
    const r = await correr(repo, { env: cuelgue() });
    const motivos = r.salida.split("\n").filter((l) => l.startsWith("  * packages/uno no terminó"));
    assert.equal(motivos.length, 1, contar(r));
    const sinCorrer = "\\(\\d+ pruebas de main quedaron sin correr; rastro: \\S+\\)";
    assert.match(
      motivos[0],
      new RegExp(
        `las pruebas del PR ${POR_AVISO} ${sinCorrer}; las pruebas de main contra el código del PR ${POR_AVISO} ${sinCorrer}`,
      ),
    );
    assert.equal(r.codigo, 1);
    assert.doesNotMatch(r.salida, /Una prueba de main desaparece/);
  });

  it("si un paquete se cuelga solo contra el código de main, es rojo, porque no se pudo mirar", {
    timeout: 200_000,
  }, async () => {
    // La prueba nueva termina con el código del PR y no termina con el de main (le falta `solo-pr`):
    // es lo que pasa con la prueba de un arreglo de un cuelgue. Sin el aviso en las cifras, el PR
    // citaría "fallan 0" de una prueba que con main no termina.
    const repo = armarPr((r) => {
      escribir(r, "packages/tres/src/solo-pr.ts", "export const LISTO = true;\n");
      escribir(
        r,
        "packages/tres/src/nueva.test.ts",
        `import { existsSync, readFileSync, writeFileSync } from "node:fs";\nimport { expect, it } from "vitest";\n\n${COLGARSE}\nit("espera lo que solo trae el PR", async () => {\n  if (!existsSync(new URL("./solo-pr.ts", import.meta.url))) {\n    await colgarse("espera lo que solo trae el PR");\n  }\n  expect(1).toBeGreaterThan(0);\n}, 600_000);\n`,
      );
    });
    const r = await correr(repo, { env: cuelgue() });
    rojo(
      r,
      new RegExp(
        `No se pudo saber qué pruebas de packages/tres/src/nueva\\.test\\.ts pasan con el código de main: packages/tres no terminó: [^\\n]*${POR_AVISO}`,
      ),
    );
    assert.match(r.salida, /igual-con-main-archivo: packages\/tres\/src\/nueva\.test\.ts \| /);
  });

  it("sin la compuerta en main no hay con qué probar, y el lanzador lo dice sin dar rojo", async () => {
    const vacio = join(carpeta, "sin-compuerta");
    mkdirSync(vacio);
    git(vacio, "init", "-q", "-b", "main");
    escribir(vacio, "a.txt", "a\n");
    git(vacio, "add", "-A");
    git(vacio, "commit", "-q", "-m", "a");
    const sha = git(vacio, "rev-parse", "HEAD");
    const r = await correr(vacio, { base: sha });
    verde(r);
    assert.match(r.salida, /main todavía no trae la compuerta/);
  });
});

/** Un PR que suma una supresión de lint (hay que declararla) y la línea que la declara. */
const prConSupresion = () =>
  armarPr((r) =>
    escribir(
      r,
      "packages/uno/src/suma.ts",
      `// ${SUPRIME} lint: de mentira\nexport const suma = (a: number, b: number): number => a + b;\n`,
    ),
  );
const DECLARA_LA_SUPRESION = "supresion: packages/uno/src/suma.ts | hace falta en esta prueba";

/**
 * Un `gh` de mentira en el PATH: falla las primeras `fallas` veces como cuando GitHub no responde
 * y después contesta `cuerpo`. Lleva la cuenta de sus llamadas en un archivo.
 */
function ghFalso({ fallas, cuerpo }) {
  const bin = join(carpeta, `gh-${contador++}`);
  mkdirSync(bin);
  writeFileSync(join(bin, "cuerpo.md"), cuerpo);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh
echo x >> "${bin}/llamadas"
if [ "$(wc -l < "${bin}/llamadas")" -le ${fallas} ]; then
  echo "Post \\"https://api.example.invalid/graphql\\": net/http: TLS handshake timeout" >&2
  exit 1
fi
cat "${bin}/cuerpo.md"
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  return {
    env: { PATH: `${bin}:${process.env.PATH}`, COMPUERTA_ESPERA_GH_MS: "10" },
    llamadas: () => readFileSync(join(bin, "llamadas"), "utf8").trim().split("\n").length,
  };
}

/** El resumen de una corrida sin lo que cambia de una a otra: el tiempo. */
const resumenDe = (salida) =>
  salida.slice(salida.indexOf("== Resumen")).replace(/^ {2}Tiempo: .*$/m, "");

describe("no poder mirar no es verde ni un rojo del PR (K14 y otro cambio)", {
  concurrency: 4,
}, () => {
  it("un archivo de prueba que la compuerta no corre se nombra, y no se dice que el PR no trae pruebas", async () => {
    // `deploy/server/…` no es node:test de `scripts/` ni de `deploy/` ni está en un paquete con
    // vitest: no corre en ningún paso. Que no corra es lo de antes; que el resumen lo calle, no.
    const repo = armarPr((r) =>
      escribir(
        r,
        "deploy/server/nueva.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("no depende de nada", () => {\n  assert.equal(2 + 2, 4);\n});\n',
      ),
    );
    const r = await correr(repo);
    verde(r);
    assert.doesNotMatch(
      r.salida,
      /el PR no agrega ni cambia archivos de prueba de vitest ni de node:test/,
    );
    assert.match(
      r.salida,
      /Archivos de prueba nuevos o cambiados que la compuerta no corre [^\n]*: 1: deploy\/server\/nueva\.test\.mjs/,
      contar(r),
    );
  });

  it("con un gh que falla las primeras veces y después responde, el resultado es el mismo", async () => {
    const repo = prConSupresion();
    const sano = ghFalso({ fallas: 0, cuerpo: bloque(DECLARA_LA_SUPRESION) });
    const flojo = ghFalso({ fallas: 4, cuerpo: bloque(DECLARA_LA_SUPRESION) });
    const [sinFallas, conFallas] = await Promise.all([
      correr(repo, { extra: ["--pr", "7"], env: sano.env }),
      correr(repo, { extra: ["--pr", "7"], env: flojo.env }),
    ]);
    verde(sinFallas);
    verde(conFallas);
    assert.equal(resumenDe(conFallas.salida), resumenDe(sinFallas.salida));
    assert.match(sinFallas.salida, /DECLARA 1 cambio/);
    assert.equal(sano.llamadas(), 1);
    assert.equal(flojo.llamadas(), 5);
    assert.match(conFallas.salida, /intento 4 de 5: .*TLS handshake timeout/);
  });

  it("con gh caído dice que no pudo leer la descripción, y no que las declaraciones no se sostienen", async () => {
    const caido = ghFalso({ fallas: 1000, cuerpo: "" });
    const r = await correr(prConSupresion(), { extra: ["--pr", "7"], env: caido.env });
    assert.equal(r.codigo, 3, contar(r));
    assert.equal(caido.llamadas(), 5);
    assert.match(r.salida, /No se pudo leer la descripción del PR: gh no pudo leer el PR #7/);
    assert.match(r.salida, /RESULTADO DE LA COMPUERTA: NO SE PUDO LEER LA DESCRIPCIÓN DEL PR/);
    assert.doesNotMatch(r.salida, /Motivos del rojo|Declaración|VERDE|ROJO/);
    // No corre nada: sin la descripción no hay con qué juzgar.
    assert.doesNotMatch(r.salida, /Reglas de texto/);
  });

  it("un archivo de declaración que no existe se dice igual, sin dar verde", async () => {
    const r = await correr(prConSupresion(), {
      extra: ["--declaracion", join(carpeta, "no-existe.md")],
    });
    assert.equal(r.codigo, 3, contar(r));
    assert.match(r.salida, /no se pudo leer .*no-existe\.md/);
  });

  it("sin biome no hay lint con la configuración de main: es rojo y no un aviso", async () => {
    const repo = armarPr((r) => escribir(r, "nota.txt", "una nota\n"));
    const r = await correr(repo, { env: { COMPUERTA_BIOME: join(carpeta, "sin-biome") } });
    rojo(r, /No hay biome en .*sin-biome: no se corrió el lint/);
  });

  it("una lista de las pruebas de main que sale vacía es rojo, no «ninguna desaparece»", async () => {
    const falso = join(carpeta, `vitest-vacio-${contador++}.mjs`);
    writeFileSync(
      falso,
      `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(process.argv.find((a) => a.startsWith("--outputFile=")).slice(13), '{"testResults":[]}');
`,
    );
    chmodSync(falso, 0o755);
    const repo = armarPr((r) => escribir(r, "nota.txt", "una nota\n"));
    const r = await correr(repo, { env: { COMPUERTA_VITEST: falso } });
    rojo(r, /La lista de las pruebas de main de packages\/uno salió vacía/);
  });

  it("un árbol sin ningún paquete con pruebas es rojo aunque no haya nada que comparar", async () => {
    const repo = armarPr((r) => {
      for (const paquete of ["uno", "dos", "tres"]) {
        escribir(r, `packages/${paquete}/package.json`, `{"name":"@fx/${paquete}"}\n`);
      }
    });
    rojo(await correr(repo), /No se encontró ningún paquete con pruebas/);
  });

  it("borrar la configuración de Playwright y los recorridos hace que desaparezcan todos", async () => {
    const repo = armarPr(
      (r) => {
        rmSync(join(r, "apps/web/playwright.config.ts"));
        rmSync(join(r, "apps/web/e2e"), { recursive: true });
      },
      { de: "main-recorridos" },
    );
    const r = await correr(repo, { base: mainConRecorridos });
    rojo(r, /Un recorrido de main desaparece: apps\/web\/e2e\/entrar\.spec\.ts/);
    assert.match(r.salida, /Recorridos: 2 en main, 0 en el PR/);
  });

  it("borrar solo la configuración de Playwright es rojo: sus recorridos ya no se pueden listar", async () => {
    const repo = armarPr((r) => rmSync(join(r, "apps/web/playwright.config.ts")), {
      de: "main-recorridos",
    });
    rojo(
      await correr(repo, { base: mainConRecorridos }),
      /Hay recorridos \(apps\/web\/e2e\/entrar\.spec\.ts\) y falta apps\/web\/playwright\.config\.ts/,
    );
  });

  it("si git no puede leer el árbol de main, el lanzador da rojo y no dice que main no trae la compuerta", async () => {
    const roto = join(carpeta, `main-roto-${contador++}`);
    mkdirSync(roto);
    git(roto, "init", "-q", "-b", "main");
    escribir(roto, "a.txt", "a\n");
    git(roto, "add", "-A");
    git(roto, "commit", "-q", "-m", "a");
    const sha = git(roto, "rev-parse", "HEAD");
    const arbolDeMain = git(roto, "rev-parse", "HEAD^{tree}");
    rmSync(join(roto, ".git/objects", arbolDeMain.slice(0, 2), arbolDeMain.slice(2)), {
      force: true,
    });
    const r = await correr(roto, { base: sha });
    assert.notEqual(r.codigo, 0, r.salida);
    assert.doesNotMatch(r.salida, /todavía no trae la compuerta/);
  });
});

describe("una prueba que sigue verde sin lo que dice probar (K1)", { concurrency: 4 }, () => {
  /** Un PR que cambia `suma`, suma una prueba que depende del cambio y dos que no. */
  const prDeK1 = () =>
    armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => a + b;\nexport const CERO = 0;\n",
      );
      escribir(
        r,
        "packages/uno/src/suma.test.ts",
        `${PRUEBA_SUMA.replace('import { suma } from "./suma";', 'import * as modulo from "./suma";\nconst { suma } = modulo;')}
it("depende del cambio", () => {
  expect(Reflect.get(modulo, "CERO")).toBe(0);
});

it("no depende del cambio", () => {
  expect(suma(2, 2)).toBe(4);
});
`,
      );
      escribir(
        r,
        "scripts/hola.test.mjs",
        `${ARCHIVOS_DE_MAIN["scripts/hola.test.mjs"]}
test("de node que no depende de nada", () => {
  assert.equal(2, 1 + 1);
});
`,
      );
    });
  const NUEVA = "packages/uno/src/suma.test.ts :: no depende del cambio";
  const DE_NODE = "scripts/hola.test.mjs :: de node que no depende de nada";

  it("marca con archivo y línea la nueva que pasa con main, y solo esa; declarada, da verde", async () => {
    const repo = prDeK1();
    const r = await correr(repo);
    rojo(
      r,
      /también pasa con el código de main: packages\/uno\/src\/suma\.test\.ts :: no depende del cambio\n\s+packages\/uno\/src\/suma\.test\.ts:\d+ \(es nueva\)/,
    );
    assert.match(r.salida, /scripts\/hola\.test\.mjs:\d+ \(es nueva\)/);
    assert.match(r.salida, /nuevas o cambiadas que también pasan: 2/);
    // Ni la que depende del cambio ni las de main sin tocar.
    assert.doesNotMatch(r.salida, /igual-con-main: [^\n]*(suma dos|suma con cero|:: hola)/);
    assert.doesNotMatch(r.salida, /igual-con-main: [^\n]*suma\.test\.ts :: depende/);
    const declarada = await correr(repo, {
      cuerpo: bloque(
        `igual-con-main: ${NUEVA} | guarda de una conducta que ya estaba`,
        `igual-con-main: ${DE_NODE} | guarda de una conducta que ya estaba`,
      ),
    });
    verde(declarada);
  });

  it("una prueba de main que el PR cambia y sigue pasando con main también pide razón", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/resta.test.ts",
        PRUEBA_RESTA.replace("5, 2)).toBe(3)", "9, 2)).toBe(7)"),
      ),
    );
    const r = await correr(repo);
    rojo(r, /resta\.test\.ts:\d+ \(el PR la cambia\)/);
  });

  it("una aserción contra sí misma es rojo con archivo y línea", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/resta.test.ts",
        PRUEBA_RESTA.replace("toBe(3);", "toBe(3);\n  expect(resta.name).toBe(resta.name);"),
      ),
    );
    const r = await correr(repo);
    rojo(r, /resta\.test\.ts:6 compara un valor consigo mismo/);
    verde(
      await correr(repo, {
        cuerpo: bloque(
          "contra-si-misma: packages/uno/src/resta.test.ts | comprueba que no cambia",
          "igual-con-main: packages/uno/src/resta.test.ts :: resta dos números | solo suma esa guarda",
        ),
      }),
    );
  });

  it("si la corrida contra main sale mal sin decir qué falló, no es «ninguna pasa»: se declara", async () => {
    // Solo con el código de main (sin `solo-pr`) queda una promesa rechazada sin atrapar: vitest
    // sale mal sin una prueba fallida y no se sabe qué pruebas pasan.
    const repo = armarPr((r) => {
      escribir(r, "packages/tres/src/solo-pr.ts", "export const LISTO = true;\n");
      escribir(
        r,
        "packages/tres/src/nueva.test.ts",
        `import { existsSync } from "node:fs";\nimport { expect, it } from "vitest";\n\nit("rara", () => {\n  if (!existsSync(new URL("./solo-pr.ts", import.meta.url))) Promise.reject(new Error("suelta"));\n  expect(1).toBeGreaterThan(0);\n});\n`,
      );
    });
    const r = await correr(repo);
    rojo(
      r,
      /No se pudo saber qué pruebas de packages\/tres\/src\/nueva\.test\.ts pasan [^\n]*sin una prueba ni un archivo fallido/,
    );
    verde(
      await correr(repo, {
        cuerpo: bloque(
          "igual-con-main-archivo: packages/tres/src/nueva.test.ts | es la prueba de un error sin atrapar",
        ),
      }),
    );
  });

  it("si contra el código de main vitest no deja informe, es rojo y declarar el archivo no lo arregla", async () => {
    // Un vitest de mentira que solo en C (el único paso que pide la línea de cada prueba) sale sin
    // dejar informe; en los demás pasos corre el de verdad.
    const falso = join(carpeta, `vitest-${contador++}`);
    writeFileSync(
      falso,
      `#!/bin/sh\ncase "$*" in *--includeTaskLocation*) echo roto >&2; exit 1 ;; esac\nexec "${join(RAIZ, "node_modules/.bin/vitest")}" "$@"\n`,
    );
    chmodSync(falso, 0o755);
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/resta.test.ts",
        PRUEBA_RESTA.replace("5, 2)).toBe(3)", "9, 2)).toBe(7)"),
      ),
    );
    const motivo =
      /No se pudo mirar qué pruebas pasan con el código de main: packages\/uno: vitest no dejó informe/;
    rojo(await correr(repo, { env: { COMPUERTA_VITEST: falso } }), motivo);
    rojo(
      await correr(repo, {
        env: { COMPUERTA_VITEST: falso },
        cuerpo: bloque(
          "igual-con-main-archivo: packages/uno/src/resta.test.ts | no tiene que servir",
        ),
      }),
      motivo,
    );
  });

  it("un paquete que el PR agrega entero no puede pasar con main: no se marca ni rompe", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/nuevo/package.json",
        '{"name":"@fx/nuevo","type":"module","scripts":{"test":"vitest run"}}\n',
      );
      escribir(
        r,
        "packages/nuevo/src/n.test.ts",
        'import { expect, it } from "vitest";\n\nit("del paquete nuevo", () => {\n  expect(1).toBeGreaterThan(0);\n});\n',
      );
    });
    const r = await correr(repo);
    verde(r);
    assert.match(r.salida, /1 porque su archivo no carga o su paquete no está en main/);
  });
});

describe("una prueba que depende del reloj o de la carga (K2)", { concurrency: 4 }, () => {
  const DUERME = ["sl", "eep"].join("");

  it("una espera o un tiempo medido que el PR agrega es rojo con archivo y línea; declarado, verde", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/testing/ayuda.ts",
        `${ARCHIVOS_DE_MAIN["packages/uno/src/testing/ayuda.ts"]}
export const ${DUERME} = (ms: number): Promise<void> => new Promise((listo) => listo());
export const ahora = (): number => Date.now();
`,
      ),
    );
    const r = await correr(repo);
    rojo(r, /packages\/uno\/src\/testing\/ayuda\.ts:\d+ \(tiempo medido\): export const ahora/);
    const declarada = await correr(repo, {
      cuerpo: bloque("reloj: packages/uno/src/testing/ayuda.ts | solo da la hora a una fecha"),
    });
    verde(declarada);
    assert.match(declarada.salida, /DECLARA 1 cambio/);
  });

  /**
   * Un proceso de carga de mentira que, mientras está en marcha, deja una marca: así una prueba
   * plantada sabe que corre con carga sin depender de cuánto tarde nada.
   */
  const quemadorConMarca = () => {
    const marca = join(carpeta, `marca-${contador++}`);
    const guion = `${marca}.mjs`;
    writeFileSync(
      guion,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marca)}, "con carga");
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
process.stdout.write("listo\\n");
`,
    );
    return { marca, env: { COMPUERTA_QUEMADOR: guion } };
  };

  /** Un PR con una prueba de vitest y una de node:test que fallan solo si la marca está. */
  const prQueFallaConCarga = (marca) =>
    armarPr((r) => {
      escribir(r, "packages/uno/src/cero.ts", "export const CERO = 0;\n");
      escribir(
        r,
        "packages/uno/src/carga.test.ts",
        `import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { CERO } from "./cero";

it("solo sin carga", () => {
  expect(existsSync(${JSON.stringify(marca)})).toBe(CERO === 1);
});
`,
      );
      escribir(
        r,
        "scripts/carga.test.mjs",
        `import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("de node solo sin carga", () => {
  readFileSync(new URL("../packages/uno/src/cero.ts", import.meta.url));
  assert.equal(existsSync(${JSON.stringify(marca)}), false);
});
`,
      );
    });

  it("los archivos nuevos corren otra vez con la máquina cargada: lo que falla solo así se declara", async () => {
    const quemador = quemadorConMarca();
    const repo = prQueFallaConCarga(quemador.marca);
    const r = await correr(repo, { env: quemador.env });
    rojo(r, /falla con la máquina cargada: packages\/uno\/src\/carga\.test\.ts :: solo sin carga/);
    assert.match(
      r.salida,
      /falla con la máquina cargada: scripts\/carga\.test\.mjs :: de node solo sin carga/,
    );
    assert.match(
      r.salida,
      /Con carga \(1 procesos\): 2 de 2 archivos corridos; 2 pruebas fallan solo así/,
    );
    const cuerpo = bloque(
      "falla-con-carga: packages/uno/src/carga.test.ts :: solo sin carga | es el defecto plantado",
      "falla-con-carga: scripts/carga.test.mjs :: de node solo sin carga | es el defecto plantado",
    );
    rmSync(quemador.marca);
    verde(await correr(repo, { env: quemador.env, cuerpo }));
    // La misma declaración vale en la corrida en que las dos pasan: no queda «sin uso».
    rmSync(quemador.marca);
    const sinMarca = await correr(repo, { cuerpo });
    verde(sinMarca);
    assert.match(sinMarca.salida, /Declaración de carga que vale aunque la prueba pase esta vez/);
  });

  it("si no se puede cargar la máquina es rojo: no se probó nada con carga", async () => {
    const repo = prQueFallaConCarga(join(carpeta, "nunca"));
    rojo(
      await correr(repo, { env: { COMPUERTA_QUEMADOR: join(carpeta, "no-existe.mjs") } }),
      /No se pudo cargar la máquina, así que nada se probó con carga/,
    );
  });

  it("si un proceso de carga se muere antes del final es rojo", async () => {
    const guion = join(carpeta, `quemador-corto-${contador++}.mjs`);
    writeFileSync(guion, 'process.stdout.write("listo\\n");\n');
    rojo(
      await correr(prQueFallaConCarga(join(carpeta, "nunca")), {
        env: { COMPUERTA_QUEMADOR: guion },
      }),
      /La carga no se mantuvo hasta el final/,
    );
  });

  it("si con carga vitest no deja informe, es rojo y declarar el archivo no lo arregla", async () => {
    // Un vitest de mentira que solo sin informe en la corrida con carga: la única que exige
    // aserciones y además nombra el archivo.
    const falso = join(carpeta, `vitest-${contador++}`);
    writeFileSync(
      falso,
      `#!/bin/sh\ncase "$*" in *includeTaskLocation*) ;; *requireAssertions=true*carga.test.ts*) echo roto >&2; exit 1 ;; esac\nexec "${join(RAIZ, "node_modules/.bin/vitest")}" "$@"\n`,
    );
    chmodSync(falso, 0o755);
    const repo = prQueFallaConCarga(join(carpeta, "nunca"));
    rojo(
      await correr(repo, {
        env: { COMPUERTA_VITEST: falso },
        cuerpo: bloque(
          "falla-con-carga-archivo: packages/uno/src/carga.test.ts | no tiene que servir",
        ),
      }),
      /No se pudo correr con la máquina cargada: packages\/uno: vitest no dejó informe/,
    );
  });
});

describe("la salida de una prueba que cae se guarda (ADR 0206)", { concurrency: 3 }, () => {
  /** Un PR que rompe `suma`: su prueba de main cae en P, y ninguna otra. */
  const prQueCae = () =>
    armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => a + b + 1;\n",
      ),
    );
  const motivoDeLaSalida = (r) =>
    r.salida.split("\n").find((l) => l.startsWith("  * La salida de las pruebas que cayeron"));

  it("con --guardar-en, deja ahí el informe, el reporte y la salida cruda del paquete que cayó, y lo dice en el motivo", async () => {
    const destino = join(carpeta, `guardar-${contador++}`);
    const r = await correr(prQueCae(), { extra: ["--guardar-en", destino] });
    rojo(r, /Falla: packages\/uno\/src\/suma\.test\.ts/);
    assert.equal(
      motivoDeLaSalida(r),
      `  * La salida de las pruebas que cayeron (P: packages/uno) quedó en ${destino}`,
      contar(r),
    );
    // Solo el paquete que cayó; los que pasaron no se guardan.
    assert.deepEqual(readdirSync(destino), ["P"]);
    assert.deepEqual(readdirSync(join(destino, "P")).sort(), [
      "packages_uno-0.json",
      "packages_uno-0.reporte",
      "packages_uno-0.salida.txt",
    ]);
    const informe = JSON.parse(readFileSync(join(destino, "P", "packages_uno-0.json"), "utf8"));
    const fallidas = informe.testResults
      .flatMap((archivo) => archivo.assertionResults)
      .filter((prueba) => prueba.status === "failed")
      .map((prueba) => prueba.title);
    assert.deepEqual(fallidas.sort(), ["suma con cero", "suma dos números"]);
    assert.match(
      readFileSync(join(destino, "P", "packages_uno-0.reporte"), "utf8"),
      /"tipo":"proyecto"/,
    );
    assert.ok(existsSync(join(destino, "P", "packages_uno-0.salida.txt")));
  });

  it("una prueba de node:test que cae deja su salida cruda, con su mensaje, y solo la suya", async () => {
    const destino = join(carpeta, `guardar-${contador++}`);
    const repo = armarPr((r) =>
      escribir(
        r,
        "scripts/cae.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\n' +
          'test("cae", () => {\n  assert.equal(1, 2, "el mensaje propio de la caída");\n});\n',
      ),
    );
    const r = await correr(repo, { extra: ["--guardar-en", destino] });
    rojo(r, /Falla \(node:test\): scripts\/cae\.test\.mjs :: cae/);
    assert.match(
      motivoDeLaSalida(r) ?? "",
      new RegExp(`\\(P: scripts/cae\\.test\\.mjs[,)].* quedó en ${destino}$`),
      contar(r),
    );
    assert.doesNotMatch(motivoDeLaSalida(r), /hola\.test\.mjs|packages\//);
    assert.deepEqual(readdirSync(join(destino, "P")), ["scripts_cae.test.mjs.salida.txt"]);
    assert.match(
      readFileSync(join(destino, "P", "scripts_cae.test.mjs.salida.txt"), "utf8"),
      /el mensaje propio de la caída/,
    );
  });

  it("con todo verde no guarda nada", async () => {
    const destino = join(carpeta, `guardar-${contador++}`);
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    const r = await correr(repo, { extra: ["--guardar-en", destino] });
    verde(r);
    assert.equal(motivoDeLaSalida(r), undefined);
    assert.equal(existsSync(destino), false, "con todo verde no se crea la carpeta");
  });

  it("sin --guardar-en, la deja en una carpeta nueva junto a --cuerpo", async () => {
    const junto = join(carpeta, `junto-al-cuerpo-${contador++}`);
    mkdirSync(junto);
    const cuerpo = join(junto, "pr.cuerpo");
    writeFileSync(cuerpo, "Sin declaraciones.\n");
    const r = await correr(prQueCae(), { extra: ["--cuerpo", cuerpo] });
    rojo(r, /Falla: packages\/uno\/src\/suma\.test\.ts/);
    const ruta = /quedó en (\S+)$/.exec(motivoDeLaSalida(r) ?? "")?.[1];
    assert.ok(ruta, contar(r));
    assert.equal(dirname(ruta), junto);
    assert.match(ruta, /compuerta-caidas-/);
    assert.ok(existsSync(join(ruta, "P", "packages_uno-0.json")));
  });
});

describe("antes de correr nada", { concurrency: 4 }, () => {
  it("si la corrida no exige todos los servicios es rojo", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    rojo(await correr(repo, { env: { MIXTO_TEST_REQUIRE_SERVICES: "redis" } }), /no exige/);
  });

  it("un servicio que no responde es rojo en segundos, no una corrida colgada", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    rojo(
      await correr(repo, { env: { TEST_REDIS_URL: "redis://127.0.0.1:1" } }),
      /El servicio redis no responde/,
    );
  });

  it("una variable que falta es rojo", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    rojo(await correr(repo, { env: { TEST_PG17_URL: "" } }), /le falta TEST_PG17_URL/);
  });

  it("MySQL y MariaDB también se exigen", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    const sin = await correr(repo, { env: { TEST_MYSQL_URL: "", TEST_MARIADB_URL: "" } });
    rojo(sin, /le falta TEST_MYSQL_URL/);
    rojo(sin, /le falta TEST_MARIADB_URL/);
  });

  it("SQL Server también se exige, y tiene que responder", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    rojo(await correr(repo, { env: { TEST_SQLSERVER_URL: "" } }), /le falta TEST_SQLSERVER_URL/);
    rojo(
      await correr(repo, { env: { TEST_SQLSERVER_URL: "sqlserver://u:p@127.0.0.1:1" } }),
      /El servicio sqlserver no responde/,
    );
  });

  it("MongoDB también se exige, y tiene que responder", async () => {
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => b + a;\n",
      ),
    );
    rojo(await correr(repo, { env: { TEST_MONGODB_URL: "" } }), /le falta TEST_MONGODB_URL/);
    rojo(
      await correr(repo, { env: { TEST_MONGODB_URL: "mongodb://u:p@127.0.0.1:1" } }),
      /El servicio mongodb no responde/,
    );
  });

  it("un árbol con cambios sin guardar es rojo", async () => {
    const repo = armarPr(
      (r) => escribir(r, "packages/uno/src/suma.ts", "// cambio sin guardar\n"),
      { sucio: true },
    );
    rojo(await correr(repo), /cambios sin guardar/);
  });

  it("una rama que no trae lo último de main es rojo", async () => {
    const repo = armarPr((r) => escribir(r, "nota.txt", "una nota\n"));
    // main avanza en otro lado después de que la rama salió de él.
    const otro = join(carpeta, `adelantado-${contador++}`);
    git(carpeta, "clone", "-q", "--no-hardlinks", join(carpeta, "main"), otro);
    escribir(otro, "otra.txt", "otra\n");
    git(otro, "add", "-A");
    git(otro, "commit", "-q", "-m", "main avanza");
    git(repo, "fetch", "-q", otro, "HEAD");
    const nuevo = git(repo, "rev-parse", "FETCH_HEAD");
    rojo(await correr(repo, { base: nuevo }), /no está dentro de esta rama/);
  });
});

describe("las piezas", { concurrency: 4 }, () => {
  it("lo que es del lado de las pruebas", () => {
    for (const ruta of [
      "apps/web/src/a.test.ts",
      "apps/web/e2e/helpers.ts",
      "packages/x/src/testing/y.ts",
      "packages/db/src/test-database.ts",
      "packages/x/vitest.config.ts",
      "packages/connectors/src/conformance/index.ts",
    ]) {
      assert.equal(esDelLadoDePruebas(ruta), true, ruta);
    }
    for (const ruta of ["packages/x/src/index.ts", "apps/web/src/server/files.ts", "README.md"]) {
      assert.equal(esDelLadoDePruebas(ruta), false, ruta);
    }
  });

  it("los paquetes que main no tiene son por carpeta, de cualquier clase", () => {
    const deMain = [
      "package.json",
      "apps/web/package.json",
      "packages/uno/package.json",
      // Una carpeta que main tiene sin package.json existe en main igual.
      "packages/cuatro/src/algo.ts",
    ];
    const delPr = [
      ...deMain,
      "packages/uno/src/nueva.test.ts",
      "packages/cuatro/package.json",
      "packages/widget-nuevo/package.json",
      "packages/connector-nuevo/fixtures/respuesta.json",
      "packages/sin-vitest/src/a.test.ts",
      "apps/otra/package.json",
      "scripts/nuevo.test.mjs",
      "packages/suelto.md",
    ];
    assert.deepEqual([...paquetesSinMain(deMain, delPr)].sort(), [
      "apps/otra",
      "packages/connector-nuevo",
      "packages/sin-vitest",
      "packages/widget-nuevo",
    ]);
  });

  it("qué formas de nombrar lo de prueba de un paquete nuevo ve la compuerta", () => {
    const nuevos = new Set(["packages/widget-x", "apps/otra"]);
    const delPr = new Set([
      "packages/widget-x/package.json",
      "packages/widget-x/src/index.ts",
      "packages/widget-x/src/w.test.ts",
      "packages/widget-x/fixtures/datos.json",
      "packages/widget-x/src/testing/ayuda.ts",
      "apps/otra/package.json",
      "apps/otra/src/app.ts",
    ]);
    const ve = (texto) => nombraPaqueteNuevo(texto, nuevos, delPr);
    // Desde la raíz, también dentro de una ruta relativa larga.
    assert.equal(ve('read("packages/widget-x/fixtures/datos.json")')?.carpeta, "packages/widget-x");
    assert.equal(ve('new URL("../../../packages/widget-x/fixtures/datos.json", u)')?.linea, 1);
    // Relativa desde un paquete hermano, con o sin extensión y con `.js` por `.ts`.
    assert.notEqual(ve('read("../../widget-x/fixtures/datos.json")'), null);
    assert.notEqual(ve('import { a } from "../../widget-x/src/testing/ayuda";'), null);
    assert.notEqual(ve('import { a } from "../../widget-x/src/testing/ayuda.js";'), null);
    // La carpeta entera (o una carpeta suya con algo de prueba) cuenta.
    assert.notEqual(ve('readdirSync("packages/widget-x")'), null);
    // Una plantilla de JS escrita como texto: `$` y `{` van separados para que no la lea como tal.
    const plantilla = (antes, variable, despues) => `${antes}$${"{"}${variable}}${despues}`;
    assert.notEqual(ve(plantilla("const dir = `packages/widget-x/", "nombre", "`;")), null);
    // Por piezas: el nombre como pieza y la raíz como pieza en el mismo texto.
    assert.equal(
      ve('const a = 1;\njoin(raiz, "packages", "widget-x", "fixtures", "datos.json")')?.linea,
      2,
    );
    assert.notEqual(
      ve(plantilla('join(raiz, "packages/", nombre);\nconst c = `', "base", "/widget-x/`;")),
      null,
    );
    // Subiendo hasta la raíz con piezas que son solo `..`, como las pruebas de la app (revisión 2).
    assert.equal(
      ve('const ruta = join(import.meta.dirname, "..", "..", "widget-x", "fixtures");')?.carpeta,
      "packages/widget-x",
    );
    assert.notEqual(ve('const P = resolve(aqui, "../..");\nread(join(P, "widget-x"));'), null);
    // Un import relativo no es solo `..`: no hace de raíz.
    assert.equal(ve('import { b } from "../b";\nexpect(lista).toContain("widget-x");'), null);
    // No cuentan: su código (no estaba en el árbol de main antes), el nombre de su paquete
    // (se resuelve por node_modules), una ruta que el PR no tiene, otro nombre que empieza igual,
    // el nombre suelto sin su raíz y un paquete sin nada de prueba.
    assert.equal(ve('import { a } from "../../widget-x/src/index";'), null);
    assert.equal(ve('import { a } from "packages/widget-x/src/index.js";'), null);
    assert.equal(ve('import { a } from "@fx/widget-x/testing";\nconst r = "packages";'), null);
    assert.equal(ve('read("packages/widget-x/fixtures/otro.json")'), null);
    assert.equal(ve('read("packages/widget-x2/fixtures/datos.json")'), null);
    assert.equal(ve('expect(lista).toContain("widget-x");'), null);
    assert.equal(ve('read("apps/otra/src/app.ts"); read("../otra")'), null);
  });

  it("una prueba llega a lo de un paquete nuevo por los ayudantes que importa", () => {
    const dir = mkdtempSync(join(carpeta, "sin-juzgar-"));
    escribir(dir, "packages/uno/src/a.test.ts", 'import { x } from "./testing/uno";\n');
    escribir(dir, "packages/uno/src/testing/uno.ts", 'export * from "./dos.js";\n');
    escribir(
      dir,
      "packages/uno/src/testing/dos.ts",
      'import "./uno";\nexport const x = read("../../../widget-x/fixtures/d.json");\n',
    );
    escribir(dir, "packages/uno/src/b.test.ts", 'import { suma } from "./suma";\n');
    escribir(
      dir,
      "packages/uno/src/suma.ts",
      'export const r = "../../widget-x/fixtures/d.json";\n',
    );
    escribir(dir, "packages/uno/fixtures/suelto.json", '"packages/widget-x/fixtures/d.json"\n');
    escribir(dir, "packages/widget-x/fixtures/d.json", "{}\n");
    const { pruebas, apoyos } = pruebasSinJuzgar({
      arbol: dir,
      pruebas: ["packages/uno/src/a.test.ts", "packages/uno/src/b.test.ts"],
      cambiados: [
        "packages/uno/src/testing/dos.ts",
        "packages/uno/fixtures/suelto.json",
        "packages/widget-x/fixtures/d.json",
      ],
      paquetesNuevos: new Set(["packages/widget-x"]),
      archivosPr: new Set(["packages/widget-x/fixtures/d.json"]),
    });
    // a llega por dos ayudantes (con un ciclo entre ellos); b importa código de main, que no se
    // sigue; el apoyo suelto se marca solo; el del paquete nuevo no es del árbol de main.
    assert.deepEqual([...pruebas.keys()], ["packages/uno/src/a.test.ts"]);
    assert.match(
      pruebas.get("packages/uno/src/a.test.ts"),
      /^importa packages\/uno\/src\/testing\/uno\.ts → packages\/uno\/src\/testing\/dos\.ts, que nombra/,
    );
    assert.deepEqual(
      apoyos.map((a) => a.archivo),
      ["packages/uno/fixtures/suelto.json"],
    );
  });

  it("al árbol de main no llega nada del lado de las pruebas de un paquete que main no tiene", () => {
    const dir = mkdtempSync(join(carpeta, "superponer-"));
    const destino = join(dir, "main");
    const origen = join(dir, "pr");
    escribir(destino, "packages/uno/src/vieja.test.ts", "vieja");
    escribir(destino, "packages/uno/src/quitada.test.ts", "quitada");
    escribir(origen, "packages/uno/src/vieja.test.ts", "cambiada");
    escribir(origen, "packages/uno/src/nueva.test.ts", "nueva");
    escribir(origen, "packages/widget-nuevo/src/w.test.ts", "widget");
    escribir(origen, "packages/connector-nuevo/fixtures/r.json", "{}");
    escribir(origen, "scripts/nuevo.test.mjs", "node");
    superponerLadoDePruebas(
      destino,
      origen,
      new Set(["packages/widget-nuevo", "packages/connector-nuevo"]),
    );
    assert.equal(readFileSync(join(destino, "packages/uno/src/vieja.test.ts"), "utf8"), "cambiada");
    assert.equal(readFileSync(join(destino, "packages/uno/src/nueva.test.ts"), "utf8"), "nueva");
    assert.equal(existsSync(join(destino, "packages/uno/src/quitada.test.ts")), false);
    assert.equal(readFileSync(join(destino, "scripts/nuevo.test.mjs"), "utf8"), "node");
    assert.equal(existsSync(join(destino, "packages/widget-nuevo")), false);
    assert.equal(existsSync(join(destino, "packages/connector-nuevo")), false);
  });

  it("las carpetas de paquetes de la compuerta son las del espacio de trabajo", () => {
    // Si `pnpm-workspace.yaml` suma una carpeta de paquetes y la compuerta no, un paquete nuevo
    // de esa carpeta llegaría al árbol de main y la compuerta no correría sus pruebas.
    const texto = readFileSync(join(RAIZ, "pnpm-workspace.yaml"), "utf8");
    const seccion = texto.split(/^packages:\s*$/m)[1]?.split(/^\S/m)[0] ?? "";
    const patrones = [...seccion.matchAll(/^\s*-\s*["']?([^"'\s]+)["']?\s*$/gm)].map((m) => m[1]);
    assert.deepEqual(patrones.sort(), RAICES_DE_PAQUETES.map((raiz) => `${raiz}/*`).sort());
  });

  it("las declaraciones: forma, razón y cruce con lo que la compuerta marcó", () => {
    const { declaraciones, errores } = leerDeclaraciones(
      bloque(
        "quita: a.test.ts :: x | se fue la función",
        "quita-archivo: b.test.ts | se fue el módulo",
        "inventada: c | una razón larga",
      ),
    );
    assert.equal(declaraciones.length, 2);
    assert.equal(errores.length, 1);
    const hallazgos = [
      { tipo: "quita", clave: "a.test.ts :: x", archivo: "a.test.ts", mensaje: "uno" },
      { tipo: "quita", clave: "b.test.ts :: y", archivo: "b.test.ts", mensaje: "dos" },
      { tipo: "quita", clave: "z.test.ts :: w", archivo: "z.test.ts", mensaje: "tres" },
    ];
    const cruce = cruzar(hallazgos, declaraciones);
    assert.equal(cruce.declarados.length, 2);
    assert.equal(cruce.rojos.length, 1);
    assert.match(cruce.rojos[0], /quita: z\.test\.ts :: w \| <razón>/);
    assert.equal(cruce.sinUso.length, 0);
  });

  it("un bloque ajeno al de la compuerta no declara nada", () => {
    const { declaraciones } = leerDeclaraciones("```js\nquita: a :: b | una razón larga\n```\n");
    assert.equal(declaraciones.length, 0);
  });

  it("lee el TAP de node: ok, falla, salto y pendiente, con el nombre completo", () => {
    const tap = [
      "TAP version 13",
      "# Subtest: grupo",
      "    # Subtest: una",
      "    ok 1 - una",
      "    # Subtest: dos",
      "    not ok 2 - dos",
      "not ok 1 - grupo",
      "# Subtest: otro",
      "ok 2 - otro # SKIP",
      "# Subtest: tercero",
      "ok 3 - tercero # TODO",
    ].join("\n");
    const pruebas = leerTap(tap);
    assert.deepEqual(
      pruebas.map((p) => [p.nombre, p.estado]),
      [
        ["grupo > una", "passed"],
        ["grupo > dos", "failed"],
        ["grupo", "failed"],
        ["otro", "skipped"],
        ["tercero", "todo"],
      ],
    );
  });

  /** Detiene un proceso que lanzó la prueba y dice si seguía vivo. */
  const detener = (pid) => {
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  };

  it("un comando termina cuando él termina, aunque deje un proceso suelto con su salida abierta", {
    timeout: 120_000,
  }, async () => {
    // El proceso suelto no termina nunca y hereda la salida. Esperar a que la salida se cierre es
    // esperarlo a él: el comando daría por vencido su tope sin haberse colgado.
    const r = await correrOrden("sh", ["-c", "sleep 100000 & echo $!"], {
      cwd: carpeta,
      env: process.env,
      limiteMs: 90_000,
    });
    const pid = Number(r.salida.trim());
    const seguiaVivo = Number.isInteger(pid) && pid > 0 && detener(pid);
    assert.equal(r.vencido, false);
    assert.equal(r.codigo, 0);
    assert.ok(seguiaVivo, `el proceso suelto tenía que seguir vivo: ${r.salida}`);
  });

  it("el tope corta un comando colgado aunque un proceso suelto de otro grupo tenga su salida abierta", {
    timeout: 120_000,
  }, async () => {
    // El comando deja un proceso en otro grupo de procesos (el tope no lo alcanza) y se cuelga. Al
    // vencer el tope hay que volver: si se espera a que la salida se cierre, no se vuelve nunca.
    const guion =
      'const { spawn } = require("node:child_process");' +
      'const suelto = spawn("sleep", ["100000"], { detached: true, stdio: "inherit" });' +
      "suelto.unref(); console.log(suelto.pid);" +
      // Avisa cuando ya imprimió el número: el corte no llega antes, por más que node tarde.
      'require("node:fs").writeFileSync(process.env.COMPUERTA_AVISO, "");' +
      "setInterval(() => {}, 1_000_000);";
    const r = await correrOrden(process.execPath, ["-e", guion], {
      cwd: carpeta,
      env: process.env,
      limiteMs: 90_000,
      aviso: join(carpeta, `aviso-suelto-${contador++}`),
    });
    const pid = Number(r.salida.trim());
    const seguiaVivo = Number.isInteger(pid) && pid > 0 && detener(pid);
    assert.equal(r.vencido, true);
    assert.equal(r.porAviso, true);
    assert.ok(seguiaVivo, `el proceso suelto tenía que seguir vivo: ${r.salida}`);
  });

  it("quien corre un comando no deja nada suyo en la carpeta temporal al salir", () => {
    const temporal = join(carpeta, `tmp-salidas-${contador++}`);
    mkdirSync(temporal);
    const guion =
      `import { correr } from ${JSON.stringify(join(RAIZ, "scripts/compuerta/ejecutar.mjs"))};` +
      'const r = await correr("sh", ["-c", "echo hola"], { cwd: process.cwd(), env: process.env });' +
      "process.stdout.write(r.salida);";
    const salida = execFileSync(process.execPath, ["--input-type=module", "-e", guion], {
      encoding: "utf8",
      env: { ...process.env, TMPDIR: temporal },
    });
    assert.equal(salida, "hola\n");
    assert.deepEqual(readdirSync(temporal), []);
  });

  it("las reglas de texto ven la marca en una línea agregada, pero no en un comentario", () => {
    const repo = join(carpeta, "texto");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", "main");
    escribir(repo, "a.test.ts", 'it("a", () => {\n  expect(1).toBeGreaterThan(0);\n});\n');
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "a");
    const base = git(repo, "rev-parse", "HEAD");
    escribir(
      repo,
      "a.test.ts",
      `// no se usa ${SALTA}\nit.${SALTA}("a", () => {\n  expect(1).toBeGreaterThan(0);\n});\n` +
        // Un comentario de bloque que se cierra no vuelve comentario al código que le sigue.
        `/* nota */ it.${SALTA}("b", () => {\n  expect(1).toBeGreaterThan(0);\n});\n/* it.${SALTA} */\n`,
    );
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "b");
    const punta = git(repo, "rev-parse", "HEAD");
    const { rojos } = reglasDeTexto({
      cwd: repo,
      main: base,
      punta,
      cambios: cambiosDe(repo, base, punta),
    });
    assert.equal(rojos.length, 2);
    assert.match(rojos[0], /a\.test\.ts:2/);
    assert.match(rojos[1], /a\.test\.ts:5/);
  });
});

// Un main que declara `pg`: con él la compuerta mira las bases (la foto de las pruebas es de mentira).
function armarMainConPg() {
  const destino = join(carpeta, "main-pg");
  if (existsSync(destino)) return git(destino, "rev-parse", "HEAD");
  git(carpeta, "clone", "-q", "--no-hardlinks", join(carpeta, "main"), destino);
  const ruta = "packages/uno/package.json";
  const paquete = JSON.parse(readFileSync(join(destino, ruta), "utf8"));
  paquete.devDependencies = { ...paquete.devDependencies, pg: "*" };
  escribir(destino, ruta, `${JSON.stringify(paquete, null, 2)}\n`);
  git(destino, "add", "-A");
  git(destino, "commit", "-q", "-m", "main con pg");
  return git(destino, "rev-parse", "HEAD");
}

function matarSiSigue(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

/** Una prueba que pasa y no depende de nada de main (se declara como `igual-con-main`). */
const PRUEBA_QUE_DEJA = (cuerpo) =>
  [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'import { expect, it } from "vitest";',
    'it("deja algo", () => {',
    cuerpo,
    "  expect(process.pid).toBeGreaterThan(0);",
    "});",
    "",
  ].join("\n");
const IGUAL = "igual-con-main: packages/uno/src/deja.test.ts :: deja algo | no depende de main";

describe("estado de prueba que sobrevive a una corrida (K3)", () => {
  it("un puerto escrito en una prueba pide su razón, con el archivo y la línea", async () => {
    const puerto = 4000 + 321;
    const repo = armarPr((r) =>
      escribir(r, "packages/uno/src/testing/puerto.ts", `export const puerto = ${puerto};\n`),
    );
    rojo(
      await correr(repo),
      /Puertos escritos fuera de[^\n]*\n\s+packages\/uno\/src\/testing\/puerto\.ts:1/,
    );
    verde(
      await correr(repo, {
        cuerpo: bloque("puerto: packages/uno/src/testing/puerto.ts | es un dato y nadie lo abre"),
      }),
    );
  });

  it("un proceso y un archivo que deja una prueba del PR son rojo, y se pueden declarar", async () => {
    const pids = join(carpeta, `sueltos-${contador++}.txt`);
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/deja.test.ts",
        PRUEBA_QUE_DEJA(
          '  const h = spawn(process.execPath, ["-e", "require(\'node:net\').createServer().listen(0)"], { stdio: "ignore" });\n' +
            "  h.unref();\n" +
            `  writeFileSync(${JSON.stringify(pids)}, \`\${h.pid}\\n\`, { flag: "a" });\n` +
            '  writeFileSync("sobra.txt", "x");',
        ),
      ),
    );
    try {
      const entorno = { COMPUERTA_RESIDUOS_GRACIA_MS: "500" };
      const sin = await correr(repo, { env: entorno, cuerpo: bloque(IGUAL) });
      rojo(sin, /dejó procesos:\n\s+pid \d+, que dejó /);
      assert.match(sin.salida, /dejó archivos:\n\s+\?\? packages\/uno\/sobra\.txt/);
      rmSync(join(repo, "packages/uno/sobra.txt"));
      verde(
        await correr(repo, {
          env: entorno,
          cuerpo: bloque(
            IGUAL,
            "residuo: procesos | lo planta la prueba de la compuerta",
            "residuo: archivos | lo planta la prueba de la compuerta",
          ),
        }),
      );
    } finally {
      // Son los procesos que arrancó la prueba plantada. Siguen vivos: su número no pasó a otro.
      for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
        matarSiSigue(Number(pid));
      }
    }
  });

  it("un PR sin archivos de prueba no dice que miró los procesos que deja la suite", async () => {
    // El código del PR deja un proceso cada vez que se usa, y lo usan las pruebas de main, que
    // corren en P. Ninguna prueba del PR corre después de la foto: la ventana está vacía. Verde
    // es lo que hoy se puede decir (ADR 0139, "Qué no mira"), pero sin afirmar que se miró.
    const pids = join(carpeta, `sueltos-${contador++}.txt`);
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/uno/src/suma.ts",
        'import { spawn } from "node:child_process";\nimport { writeFileSync } from "node:fs";\n' +
          "export const suma = (a: number, b: number): number => {\n" +
          '  const h = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });\n' +
          "  h.unref();\n" +
          `  writeFileSync(${JSON.stringify(pids)}, \`\${h.pid}\\n\`, { flag: "a" });\n` +
          "  return a + b;\n};\n",
      ),
    );
    try {
      const r = await correr(repo, { env: { COMPUERTA_RESIDUOS_GRACIA_MS: "500" } });
      verde(r);
      assert.doesNotMatch(r.salida, /Sin residuos: se miraron procesos/, contar(r));
      assert.match(
        r.salida,
        /Sin residuos: no corrió ninguna prueba del PR después de la foto, [^\n]*; se miraron archivos; quedaron 0/,
        contar(r),
      );
    } finally {
      // Son los procesos que arrancó el código plantado. Siguen vivos: su número no pasó a otro.
      for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
        matarSiSigue(Number(pid));
      }
    }
  });

  it("una base o un contenedor nuevos son rojo", async () => {
    const guion = join(carpeta, `foto-${contador++}.mjs`);
    const cuenta = `${guion}.cuenta`;
    // La primera foto de cada Postgres está vacía; las siguientes traen una base de más.
    writeFileSync(
      guion,
      'import { appendFileSync, readFileSync } from "node:fs";\n' +
        `appendFileSync(${JSON.stringify(cuenta)}, "x");\n` +
        `const n = readFileSync(${JSON.stringify(cuenta)}, "utf8").length;\n` +
        'console.log("RESIDUOS-BASE " + JSON.stringify({ bases: n > 2 ? ["quedo_una"] : [], roles: [], sesiones: [] }));\n',
    );
    const repo = armarPr((r) => escribir(r, "packages/uno/src/deja.test.ts", PRUEBA_QUE_DEJA("")), {
      de: "main-pg",
    });
    const docker = join(carpeta, `docker-${contador++}`);
    writeFileSync(
      docker,
      "#!/bin/sh\n" +
        `if [ "$1" = ps ]; then [ -f ${docker}.visto ] && echo abc123; touch ${docker}.visto; exit 0; fi\n` +
        `printf '/quedo-uno\\timagen:1\\t${realpathSync(repo)}/datos|\\n'\n`,
      { mode: 0o755 },
    );
    const r = await correr(repo, {
      base: mainPg,
      cuerpo: bloque(IGUAL),
      env: {
        COMPUERTA_RESIDUOS_BASE: guion,
        COMPUERTA_DOCKER: docker,
        COMPUERTA_RESIDUOS_GRACIA_MS: "0",
      },
    });
    rojo(r, /dejó bases:\n\s+quedo_una \(TEST_DATABASE_URL\)/);
    assert.match(r.salida, /dejó contenedores:\n\s+quedo-uno \(imagen imagen:1\)/);
  });

  it("no poder mirar la base, docker o los procesos es rojo y no se declara", async () => {
    const mudo = join(carpeta, `mudo-${contador++}.mjs`);
    writeFileSync(mudo, 'import { createServer } from "node:net";\ncreateServer().listen(0);\n');
    const falla = join(carpeta, `falla-${contador++}`);
    writeFileSync(falla, "#!/bin/sh\necho roto >&2\nexit 1\n", { mode: 0o755 });
    const repo = armarPr((r) => escribir(r, "packages/uno/src/deja.test.ts", PRUEBA_QUE_DEJA("")), {
      de: "main-pg",
    });
    const r = await correr(repo, {
      base: mainPg,
      cuerpo: bloque(IGUAL, "residuo: bases | no sirve: no se pudo mirar"),
      env: {
        COMPUERTA_RESIDUOS_BASE: mudo,
        COMPUERTA_RESIDUOS_PLAZO_MS: "1000",
        COMPUERTA_DOCKER: falla,
        COMPUERTA_PS: falla,
      },
    });
    rojo(r, /no se pudo mirar el Postgres de TEST_DATABASE_URL: no respondió a tiempo/);
    assert.match(r.salida, /no se pudo mirar los contenedores: .*salió con 1: roto/);
    assert.match(r.salida, /no se pudo mirar los procesos: ps no respondió/);
    assert.match(r.salida, /Declaración sin uso[^\n]*residuo: bases/);
  });
});

describe("el corte por aviso, y lo que no deja informe (ADR 0170)", { concurrency: 4 }, () => {
  /** Corre `hacer` con una variable puesta (o quitada) en el entorno de este proceso. */
  const conVariable = async (nombre, valor, hacer) => {
    const antes = process.env[nombre];
    if (valor === null) delete process.env[nombre];
    else process.env[nombre] = valor;
    try {
      return await hacer();
    } finally {
      if (antes === undefined) delete process.env[nombre];
      else process.env[nombre] = antes;
    }
  };

  it("sin la costura no hay dónde avisar y ningún comando recibe la variable", async () => {
    const env = { ...process.env };
    delete env.COMPUERTA_AVISO;
    await conVariable("COMPUERTA_CORTE_POR_AVISO", null, async () => {
      assert.equal(nuevoAviso(), null);
      const r = await correrOrden("sh", ["-c", 'echo "${COMPUERTA_AVISO-sin aviso}"'], {
        cwd: carpeta,
        env,
        aviso: nuevoAviso(),
      });
      assert.equal(r.salida, "sin aviso\n");
      assert.equal(r.porAviso, false);
    });
    await conVariable("COMPUERTA_CORTE_POR_AVISO", carpeta, () => {
      const [uno, otro] = [nuevoAviso(), nuevoAviso()];
      assert.equal(dirname(uno), carpeta);
      assert.notEqual(uno, otro, "cada comando tiene el suyo");
    });
  });

  it("sin la costura, el tope de reloj de la compuerta corta lo que no termina y es rojo", {
    timeout: 150_000,
  }, async () => {
    // Un "vitest" que no termina nunca, en ningún paquete ni paso: no hay trabajo sano que la carga
    // pueda dejar fuera del tope, así que el resultado no depende de cuánto tarde la máquina.
    const falso = join(carpeta, `vitest-colgado-${contador++}.sh`);
    writeFileSync(falso, `#!/bin/sh\nexec sleep 8${contador}0000\n`, { mode: 0o755 });
    const repo = armarPr((r) =>
      escribir(r, "packages/uno/src/nota.txt", "un cambio que no es de pruebas\n"),
    );
    const r = await correr(repo, {
      env: {
        COMPUERTA_VITEST: falso,
        COMPUERTA_LIMITE_MS: "2000",
        COMPUERTA_RECOLECCION_MS: "1000",
        COMPUERTA_CORTE_POR_AVISO: "",
      },
    });
    rojo(
      r,
      /\* packages\/uno no terminó: al listar las pruebas de main pasó el tope de 2 s [^\n]*; las pruebas del PR pasó el tope de 2 s /,
    );
    assert.doesNotMatch(r.salida, /avisó que estaba colgado/);
  });

  it("un paquete cuyo vitest muere con SIGTERM: el motivo y el rastro nombran la señal, y sus pruebas no cuentan como desaparecidas", {
    timeout: 150_000,
  }, async () => {
    // La configuración de `tres` mata al proceso de vitest que la carga: muere sin dejar informe.
    const repo = armarPr((r) =>
      escribir(
        r,
        "packages/tres/vitest.config.ts",
        'process.kill(process.pid, "SIGTERM");\nawait new Promise(() => {});\nexport default {};\n',
      ),
    );
    const r = await correr(repo, {
      cuerpo: bloque(
        "config: packages/tres/vitest.config.ts | la prueba de la compuerta la usa para morir",
        "quita: packages/tres/src/y.test.ts :: tres y | no se sabe: su paquete no corrió",
      ),
    });
    assert.equal(r.codigo, 1, contar(r));
    const motivo = r.salida
      .split("\n")
      .find((l) => l.startsWith("  * packages/tres: vitest no dejó informe en la fase P "));
    assert.ok(motivo, contar(r));
    assert.match(
      motivo,
      /\(lo mató la señal SIGTERM, sin código de salida; rastro: \S+\): 2 pruebas de main quedaron sin correr$/,
    );
    const texto = readFileSync(/rastro: (\S+)\)/.exec(motivo)[1], "utf8");
    assert.match(texto, /^Rastro de un paquete que terminó sin dejar informe/);
    assert.match(texto, /\nTerminó solo: lo mató la señal SIGTERM, sin código de salida;/);
    assert.match(texto, /== Procesos del grupo del paquete/);
    assert.doesNotMatch(r.salida, /Una prueba de main desaparece: packages\/tres/);
    assert.match(r.salida, /desaparecen 0; 2 sin correr porque su vitest no dejó informe/);
    assert.doesNotMatch(r.salida, /Declaración sin uso[^\n]*quita/);
    assert.match(r.salida, /RESULTADO DE LA COMPUERTA: ROJO/);
  });

  it("un vitest que no arranca lo dice, con lo que respondió el sistema", {
    timeout: 150_000,
  }, async () => {
    const repo = armarPr((r) =>
      escribir(r, "packages/uno/src/nota.txt", "un cambio que no es de pruebas\n"),
    );
    const r = await correr(repo, { env: { COMPUERTA_VITEST: join(carpeta, "no-hay-vitest") } });
    rojo(
      r,
      /packages\/uno: no se pudo listar las pruebas \(no arrancó: [^\n]*ENOENT[^\n]*; rastro: /,
    );
    assert.match(r.salida, /packages\/uno: vitest no dejó informe en la fase P \(no arrancó: /);
    // Sin lista no se sabe cuántas pruebas tiene el paquete: no se dice que son cero.
    assert.match(r.salida, /: no se pudo contar las pruebas de main que quedaron sin correr\n/);
    assert.doesNotMatch(r.salida, /0 pruebas de main quedaron sin correr/);
    assert.doesNotMatch(r.salida, /Una prueba de main desaparece/);
  });

  it("cómo terminó un comando se dice con su señal, o con su código y lo que ese código suele tapar", () => {
    const base = { codigo: 1, senal: null, noArranco: null };
    assert.equal(
      comoTermino({ ...base, senal: "SIGKILL" }),
      "lo mató la señal SIGKILL, sin código de salida",
    );
    assert.equal(comoTermino(base), "salió con 1, sin señal");
    assert.equal(
      comoTermino({ ...base, codigo: 143 }),
      "salió con 143, sin señal (así sale un shell o un envoltorio cuando su hijo muere con SIGTERM)",
    );
    assert.match(comoTermino({ ...base, codigo: 144 }), /cuando su hijo muere con SIG[A-Z]+\)$/);
    assert.equal(comoTermino({ ...base, noArranco: "Error: ENOENT" }), "no arrancó: Error: ENOENT");
  });

  it("el plazo propio de `ps` vale aunque el de la recolección sea mínimo", {
    timeout: 150_000,
  }, async () => {
    const env = {
      PATH: process.env.PATH,
      COMPUERTA_RASTROS: join(carpeta, `rastros-ps-${contador++}`),
      COMPUERTA_RECOLECCION_MS: "1",
      COMPUERTA_PS_MS: "120000",
    };
    const { ruta } = await recogerRastro({
      correr: correrOrden,
      arbol: carpeta,
      paquete: "packages/ps",
      fase: "P",
      comando: "vitest run",
      limiteMs: 1000,
      pid: process.pid,
      salida: "",
      env,
    });
    assert.match(readFileSync(ruta, "utf8"), /pid ppid grupo tiempo estado comando/);
  });

  it("lo que una falla muestra trae el primer motivo aunque después venga una lista larga", () => {
    const relleno = Array.from(
      { length: 200 },
      (_, i) => `  * Una prueba de main desaparece: ${i}`,
    );
    const salida = ["== P", "  * la causa de todo", ...relleno, "x".repeat(5000)].join("\n");
    assert.match(contar({ salida }), /^motivos de rojo \(201\):\n {2}\* la causa de todo\n/);
  });
});

describe("the gate in parts judges the same as the whole one (ADR 0301)", () => {
  const PARTS = 3;
  // Two test files are enough to cut a package in slices, so the slices are tried too.
  const env = { COMPUERTA_ARCHIVOS_POR_TRAMO: "2" };
  const summary = (salida) =>
    salida
      .slice(salida.indexOf("== Resumen de la compuerta"))
      .split("\n")
      .filter((l) => !/Tiempo:|quedó en|no se guardó/.test(l))
      .sort();

  async function inParts(repo, cuerpo, { missing = null } = {}) {
    const folder = join(carpeta, `partes-${contador++}`);
    const runs = await Promise.all(
      Array.from({ length: PARTS }, (_, i) => i + 1)
        .filter((k) => k !== missing)
        .map((k) =>
          correr(repo, {
            cuerpo,
            env,
            extra: ["--parte", `${k}/${PARTS}`, "--dejar-en", folder],
          }),
        ),
    );
    for (const run of runs) {
      assert.equal(run.codigo, 0, contar(run));
      assert.doesNotMatch(run.salida, /RESULTADO DE LA COMPUERTA/, "a part does not judge");
    }
    return { runs, joined: await correr(repo, { cuerpo, env, extra: ["--juntar", folder] }) };
  }

  it("a red PR gives the same reasons, and no unit runs twice", async () => {
    const repo = armarPr((r) => {
      escribir(
        r,
        "packages/uno/src/suma.ts",
        "export const suma = (a: number, b: number): number => a - b;\n",
      );
      escribir(
        r,
        "packages/uno/src/resta.test.ts",
        'import { expect, it } from "vitest";\n\nit("otra", () => {\n  expect(1).toBe(1);\n});\n',
      );
      escribir(
        r,
        "scripts/hola.test.mjs",
        'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("chao", () => {\n  assert.equal(1, 2);\n});\n',
      );
    });
    const [whole, { runs, joined }] = await Promise.all([correr(repo), inParts(repo, null)]);
    assert.equal(whole.codigo, 1, contar(whole));
    assert.equal(joined.codigo, 1, contar(joined));
    assert.deepEqual(summary(joined.salida), summary(whole.salida));
    const units = runs.flatMap((r) =>
      r.salida.split("\n").filter((l) => /^ {2}\S.*: \d+ s$/.test(l)),
    );
    assert.ok(
      units.some((l) => /packages\/uno 2\/3: /.test(l)),
      "no slice was run",
    );
    const names = units.map((l) => l.replace(/: \d+ s$/, ""));
    // Each package appears once in the list and once in P or A; each slice, once per phase.
    for (const name of new Set(names)) {
      assert.ok(names.filter((n) => n === name).length <= 3, `${name} ran too many times`);
    }
  });

  it("a green PR is green", async () => {
    const repo = armarPr((r) => escribir(r, "LEEME.md", "hola\n"));
    const [whole, { joined }] = await Promise.all([correr(repo), inParts(repo, null)]);
    assert.equal(whole.codigo, 0, contar(whole));
    assert.equal(joined.codigo, 0, contar(joined));
    assert.deepEqual(summary(joined.salida), summary(whole.salida));
  });

  it("without the results of one part it is not green", async () => {
    const repo = armarPr((r) => escribir(r, "LEEME.md", "hola\n"));
    const { joined } = await inParts(repo, null, { missing: 2 });
    assert.equal(joined.codigo, 2, contar(joined));
    assert.match(joined.salida, /Ninguna parte dejó el resultado de/);
    assert.doesNotMatch(joined.salida, /RESULTADO DE LA COMPUERTA: VERDE/);
  });
});
