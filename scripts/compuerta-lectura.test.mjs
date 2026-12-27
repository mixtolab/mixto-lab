// K14: ninguna comprobación de la compuerta queda en verde si no pudo leer lo que tenía
// que mirar. Aquí, cada lectura con una entrada ilegible, pieza por pieza; las que necesitan la
// compuerta entera están en compuerta.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { leerDeclaraciones } from "./compuerta/declaracion.mjs";
import { correrVitest, listarVitest } from "./compuerta/ejecutar.mjs";
import { reglasDeTexto } from "./compuerta/estatica.mjs";
import { cambios as cambiosDe } from "./compuerta/git.mjs";
import { correrNode } from "./compuerta/nodetest.mjs";
import { listarRecorridos } from "./compuerta/recorridos.mjs";

// Las marcas que la compuerta prohíbe se arman por partes: este archivo no las escribe enteras.
const SALTA = ["s", "kip"].join("");
const SUPRIME = ["biome", "ignore"].join("-");

let carpeta;
let contador = 0;

before(() => {
  carpeta = mkdtempSync(join(tmpdir(), "compuerta-lectura-"));
});
after(() => rmSync(carpeta, { recursive: true, force: true }));

function nueva() {
  const ruta = join(carpeta, `c-${contador++}`);
  mkdirSync(ruta);
  return ruta;
}

function escribir(raiz, ruta, texto) {
  mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
  writeFileSync(join(raiz, ruta), texto);
}

// Los commits llevan una hora fija: así cada repo sale con los mismos objetos en cada corrida.
// Con esta hora, el commit de main del primer caso empieza con 17, igual que su árbol, y eso es lo
// que hace empaquetar al mantenimiento automático de git (ver `repoCon`): si alguien lo vuelve a
// dejar prendido, ese caso cae en cada corrida y no una vez cada 256.
const HORA_DE_LOS_COMMITS = "1767225782 +0000";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Prueba", "-c", "user.email=p@example.test", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: HORA_DE_LOS_COMMITS,
      GIT_COMMITTER_DATE: HORA_DE_LOS_COMMITS,
    },
  }).trim();

/** Un repo con dos commits: `antes` (main) y `despues` (la punta del PR). */
function repoCon(antes, despues) {
  const repo = nueva();
  git(repo, "init", "-q", "-b", "main");
  // `romperObjeto` necesita los objetos sueltos. `git commit` lanza por detrás `git maintenance run
  // --auto`, que en git 2.54 empaqueta todo si estima más de 256 objetos sueltos; lo estima contando
  // los de `objects/17` por 256, así que dos ahí bastan. El árbol de main del primer caso empieza con
  // 17; si el commit también (una hora de cada 256), el objeto que se iba a borrar ya estaba en un
  // pack. Por eso cayó esta prueba en el control.
  git(repo, "config", "maintenance.auto", "false");
  git(repo, "config", "gc.auto", "0");
  for (const [ruta, texto] of Object.entries(antes)) escribir(repo, ruta, texto);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  const main = git(repo, "rev-parse", "HEAD");
  for (const [ruta, texto] of Object.entries(despues)) escribir(repo, ruta, texto);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "pr");
  const punta = git(repo, "rev-parse", "HEAD");
  return { repo, main, punta };
}

const reglas = ({ repo, main, punta }) =>
  reglasDeTexto({ cwd: repo, main, punta, cambios: cambiosDe(repo, main, punta) });

/** Borra de la base de objetos el contenido de un archivo en una revisión: git ya no lo puede leer. */
function romperObjeto({ repo }, revision, ruta) {
  const sha = git(repo, "rev-parse", `${revision}:${ruta}`);
  const suelto = join(repo, ".git/objects", sha.slice(0, 2), sha.slice(2));
  // El caso se arma así o no se arma: si el objeto no está suelto, la prueba lo dice con lo que hay.
  if (!existsSync(suelto))
    assert.fail(
      `${ruta} en ${revision} no está suelto en la base de objetos:\n${git(repo, "count-objects", "-v")}`,
    );
  unlinkSync(suelto);
  // Y comprueba que rompió lo que dice: git ya no puede leer ese contenido.
  assert.throws(() => git(repo, "cat-file", "-e", sha), `git todavía lee ${ruta} en ${revision}`);
}

const DOS_ASERCIONES = "expect(1).toBe(1);\nexpect(2).toBe(2);\n";

describe("las reglas de texto, si git no puede leer", () => {
  it("no leer la versión de main de una prueba es un error con su ruta, no «sin aflojar»", () => {
    const caso = repoCon({ "a.test.ts": DOS_ASERCIONES }, { "a.test.ts": "expect(1).toBe(1);\n" });
    const cambios = cambiosDe(caso.repo, caso.main, caso.punta);
    romperObjeto(caso, caso.main, "a.test.ts");
    assert.throws(
      () => reglasDeTexto({ cwd: caso.repo, main: caso.main, punta: caso.punta, cambios }),
      /a\.test\.ts/,
    );
  });

  it("no leer la versión de la punta es un error con su ruta, no «sin marcas»", () => {
    const caso = repoCon(
      { "a.ts": "export const a = 1;\n" },
      { "a.ts": `// ${SUPRIME} x: y\nexport const a = 2;\n` },
    );
    const cambios = cambiosDe(caso.repo, caso.main, caso.punta);
    romperObjeto(caso, caso.punta, "a.ts");
    assert.throws(
      () => reglasDeTexto({ cwd: caso.repo, main: caso.main, punta: caso.punta, cambios }),
      /a\.ts/,
    );
  });

  it("un atributo de git que declara binario el archivo no esconde sus líneas", () => {
    const caso = repoCon(
      { "a.test.ts": "expect(1).toBe(1);\n" },
      {
        ".gitattributes": "*.test.ts -diff\n",
        "a.test.ts": `expect(1).toBe(1);\nit.${SALTA}("x", () => {});\n`,
      },
    );
    assert.match(reglas(caso).rojos.join("\n"), /a\.test\.ts:2 agrega una marca/);
  });

  it("una línea agregada que empieza con ++ no se confunde con la cabecera del diff", () => {
    const caso = repoCon(
      { "a.test.ts": "expect(1).toBe(1);\n" },
      { "a.test.ts": `expect(1).toBe(1);\n++n; it.${SALTA}("x", () => {});\n` },
    );
    assert.match(reglas(caso).rojos.join("\n"), /a\.test\.ts:2 agrega una marca/);
  });

  it("una ruta con corchetes se lee como ruta y no como patrón", () => {
    const caso = repoCon(
      { "app/[id]/a.test.ts": "expect(1).toBe(1);\n", "app/i/a.test.ts": "expect(1).toBe(1);\n" },
      {
        // Leída como patrón, la ruta con corchetes calza también app/i y repite su marca.
        "app/[id]/a.test.ts": "expect(1).toBe(1);\nexpect(2).toBe(2);\n",
        "app/i/a.test.ts": `expect(1).toBe(1);\nit.${SALTA}("x", () => {});\n`,
      },
    );
    const { rojos } = reglas(caso);
    assert.equal(rojos.length, 1, rojos.join("\n"));
    assert.match(rojos[0], /^app\/i\/a\.test\.ts:2 /);
  });
});

describe("las declaraciones, si el bloque no se puede leer", () => {
  it("un bloque compuerta sin cerrar es un error y no un cuerpo sin declaraciones", () => {
    const { errores } = leerDeclaraciones(
      "Texto\n```compuerta\nafloja: a.test.ts | porque sí, claro\n",
    );
    assert.equal(errores.length, 1);
    assert.match(errores[0], /sin cerrar.*línea 2/);
  });

  it("mencionar el bloque a mitad de una frase no es abrirlo", () => {
    assert.deepEqual(leerDeclaraciones("Pega un bloque ```compuerta en el PR.\n").errores, []);
  });
});

/** Un ejecutable de mentira, escrito en node. */
function ejecutable(codigo) {
  const ruta = join(nueva(), "falso.mjs");
  writeFileSync(ruta, `#!/usr/bin/env node\n${codigo}`);
  chmodSync(ruta, 0o755);
  return ruta;
}

/** Deja una variable de entorno puesta mientras corre `trabajo` y la repone al salir. */
async function conVariable(nombre, valor, trabajo) {
  const antes = process.env[nombre];
  process.env[nombre] = valor;
  try {
    return await trabajo();
  } finally {
    if (antes === undefined) delete process.env[nombre];
    else process.env[nombre] = antes;
  }
}

function arbolConPaquete() {
  const arbol = nueva();
  escribir(arbol, "packages/uno/package.json", '{"scripts":{"test":"vitest run"}}');
  escribir(arbol, "packages/uno/src/a.test.ts", "// vacío\n");
  return arbol;
}

/** Un vitest de mentira que deja `informe` donde se le pide y sale con `codigo`. */
const vitestFalso = (informe, codigo) =>
  ejecutable(`import { writeFileSync } from "node:fs";
const salida = process.argv.find((a) => a.startsWith("--outputFile=")).slice(13);
writeFileSync(salida, ${JSON.stringify(informe)}.replaceAll("__CWD__", process.cwd()));
process.exit(${codigo});
`);

const informeCon = (estado) =>
  JSON.stringify({
    testResults: [
      {
        name: "__CWD__/src/a.test.ts",
        status: "passed",
        assertionResults: [{ title: "una", status: estado }],
      },
    ],
  });

describe("lo que dejan las herramientas de prueba, si no se puede leer", () => {
  const listar = (arbol) =>
    listarVitest({ arbol, paquete: "packages/uno", carpetaSalida: nueva(), env: process.env });

  it("una lista de main cortada (vitest sale mal sin decir qué archivo falló) no se da por buena", async () => {
    const r = await conVariable("COMPUERTA_VITEST", vitestFalso(informeCon("skipped"), 1), () =>
      listar(arbolConPaquete()),
    );
    assert.match(r.problema ?? "", /packages\/uno: .*salió con 1/);
  });

  it("un informe que no es JSON es un problema que nombra el paquete, al listar y al correr", async () => {
    const arbol = arbolConPaquete();
    await conVariable("COMPUERTA_VITEST", vitestFalso('{"testResults":[', 0), async () => {
      assert.match((await listar(arbol)).problema ?? "", /packages\/uno: .*no se pudo leer/);
      const corrida = await correrVitest({
        arbol,
        paquete: "packages/uno",
        carpetaSalida: nueva(),
        env: process.env,
      });
      assert.match(corrida.problema ?? "", /packages\/uno: .*no se pudo leer/);
    });
  });

  it("node:test que sale mal sin ninguna prueba fallida en lo que se leyó es un problema", async () => {
    // Un `node` de mentira: la salida que se alcanza a leer trae solo aciertos y el proceso sale mal.
    const bin = nueva();
    writeFileSync(join(bin, "node"), "#!/bin/sh\necho 'ok 1 - pasa'\nexit 1\n");
    chmodSync(join(bin, "node"), 0o755);
    const { problemas } = await correrNode({
      arbol: nueva(),
      archivos: ["scripts/x.test.mjs"],
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.match(problemas.join("\n"), /scripts\/x\.test\.mjs: salió con 1/);
  });

  function arbolConRecorridos({ conConfiguracion }) {
    const arbol = nueva();
    escribir(arbol, "apps/web/package.json", "{}");
    escribir(arbol, "apps/web/e2e/a.spec.ts", "// recorrido\n");
    if (conConfiguracion) escribir(arbol, "apps/web/playwright.config.ts", "export default {};\n");
    return arbol;
  }

  const playwrightFalso = (informe, codigo) =>
    ejecutable(
      `process.stdout.write(${JSON.stringify(JSON.stringify(informe))});\nprocess.exitCode = ${codigo};\n`,
    );

  const UNA_LISTADA = { suites: [{ title: "a", specs: [{ file: "a.spec.ts", title: "entra" }] }] };

  it("una lista de recorridos con errores de carga no se da por buena aunque traiga algunos", async () => {
    const informe = { ...UNA_LISTADA, errors: [{ message: "b.spec.ts no carga" }] };
    const r = await conVariable("COMPUERTA_PLAYWRIGHT", playwrightFalso(informe, 1), () =>
      listarRecorridos(arbolConRecorridos({ conConfiguracion: true }), process.env),
    );
    assert.match(r.problema ?? "", /b\.spec\.ts no carga/);
  });

  it("si listar recorridos sale mal sin decir por qué, tampoco", async () => {
    const r = await conVariable("COMPUERTA_PLAYWRIGHT", playwrightFalso(UNA_LISTADA, 1), () =>
      listarRecorridos(arbolConRecorridos({ conConfiguracion: true }), process.env),
    );
    assert.match(r.problema ?? "", /salió con 1/);
  });

  it("haber recorridos sin la configuración que los lista es un problema, no «no hay recorridos»", async () => {
    const r = await listarRecorridos(arbolConRecorridos({ conConfiguracion: false }), process.env);
    assert.match(r.problema ?? "", /apps\/web\/e2e\/a\.spec\.ts.*playwright\.config\.ts/);
  });
});
