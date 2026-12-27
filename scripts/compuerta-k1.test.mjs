// K1 (ADR 0139): una prueba que sigue verde sin lo que dice probar. Aquí, las piezas:
// el lector de código, qué prueba es «nueva o cambiada» y la regla de la aserción contra sí misma,
// cada una con su defecto plantado y con una entrada que no se puede leer. La compuerta entera está
// en compuerta.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { comparadasConsigoMismas, tapar, tramoDePrueba } from "./compuerta/codigo.mjs";
import { reglasDeTexto } from "./compuerta/estatica.mjs";
import { cambios as cambiosDe } from "./compuerta/git.mjs";
import { lineasTocadas, pasanConMain } from "./compuerta/igual-con-main.mjs";
import { leerLineas, leerTap } from "./compuerta/nodetest.mjs";

const REPORTERO = new URL("./compuerta/reportero-node.mjs", import.meta.url);

let carpeta;
let contador = 0;
before(() => {
  carpeta = mkdtempSync(join(tmpdir(), "compuerta-k1-"));
});
after(() => rmSync(carpeta, { recursive: true, force: true }));

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Prueba", "-c", "user.email=p@example.test", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

/** Un repo con `ruta` (`a.test.ts`) en main (`antes`) y en la punta (`despues`). */
function repoCon(antes, despues, ruta = "a.test.ts") {
  const repo = join(carpeta, `r-${contador++}`);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  mkdirSync(dirname(join(repo, ruta)), { recursive: true });
  writeFileSync(join(repo, ruta), antes);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "main");
  const main = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, ruta), despues);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "pr");
  return { repo, main, punta: git(repo, "rev-parse", "HEAD") };
}

const reglas = ({ repo, main, punta }) =>
  reglasDeTexto({ cwd: repo, main, punta, cambios: cambiosDe(repo, main, punta) });
const deSiMisma = (r) => r.hallazgos.filter((h) => h.tipo === "contra-si-misma");

describe("una aserción que compara un valor consigo mismo", () => {
  it("se ve en una línea, partida en varias y con assert", () => {
    const texto = [
      "expect(ROWS.resource.upload).toBe(ROWS.resource.upload);",
      "expect(clave('a', 1)).toEqual(",
      "  clave('a', 1),",
      ");",
      'assert.deepStrictEqual(lista[0], lista[0], "mensaje");',
    ].join("\n");
    assert.deepEqual(
      comparadasConsigoMismas(texto).map((a) => [a.desde, a.hasta]),
      [
        [1, 1],
        [2, 4],
        [5, 5],
      ],
    );
  });

  it("se ve cuando lo esperado es una rama de la condicional medida (la forma de otro cambio)", () => {
    const texto =
      'expect(leer(R).familia === "sql" ? undefined : R.recurso.subida).toEqual(\n  R.recurso.subida,\n);\n';
    assert.equal(comparadasConsigoMismas(texto).length, 1);
    assert.deepEqual(comparadasConsigoMismas("expect(c ? a.b : a.c).toEqual(a.b);\n"), []);
    assert.deepEqual(comparadasConsigoMismas("expect(x?.y).toEqual(y);\n"), []);
  });

  it("no marca dos valores distintos, una negación ni lo escrito dentro de un texto o un comentario", () => {
    const texto = [
      'expect("a b").toBe("ab");',
      "expect(a).not.toBe(a);",
      "expect(a.b).toBe(a.c);",
      "assert.equal(fn(x), fn(y));",
      'const t = "expect(x).toBe(x)";',
      "// expect(x).toBe(x)",
      "const p = `expect(x).toBe(x)`;",
      "const r = /expect\\(x\\)\\.toBe\\(x\\)/;",
    ].join("\n");
    assert.deepEqual(comparadasConsigoMismas(texto), []);
  });

  it("la que el PR agrega se marca con su archivo y su línea; la que main ya tenía, no", () => {
    const vieja = "expect(a).toBe(a);\n";
    const sinTocar = reglas(repoCon(vieja, `${vieja}expect(b).toBe(2);\n`));
    assert.deepEqual(deSiMisma(sinTocar), []);
    const plantada = reglas(repoCon(vieja, `${vieja}expect(b.c).toBe(b.c);\n`));
    assert.equal(deSiMisma(plantada).length, 1);
    assert.match(deSiMisma(plantada)[0].mensaje, /a\.test\.ts:2 compara un valor consigo mismo/);
    assert.doesNotMatch(deSiMisma(plantada)[0].mensaje, /a\.test\.ts:1 /);
  });

  it("un archivo que no se puede leer es rojo con su nombre, no «sin aserciones así»", () => {
    for (const roto of ["const t = `sin cerrar;\n", "/* sin cerrar\n", "expect(a\n"]) {
      const r = reglas(repoCon("\n", roto));
      assert.equal(r.rojos.length, 1, roto);
      assert.match(r.rojos[0], /a\.test\.ts: no se pudo leer para mirar sus aserciones: .*línea 1/);
    }
  });

  it("tapar conserva el largo y las líneas, y un apóstrofo suelto no se come el resto", () => {
    const texto = "const a = <p>it's</p>;\nexpect(x).toBe(x);\n";
    assert.equal(tapar(texto).length, texto.length);
    assert.equal(comparadasConsigoMismas(texto).length, 1);
  });
});

describe("qué prueba es nueva o cambiada", () => {
  const ARCHIVO = [
    'describe("g", () => {', // 1
    "  it.each([", // 2
    "    1,", // 3
    "    2,", // 4
    '  ])("n %i", (n) => {', // 5
    "    expect(n).toBe(n + 0);", // 6
    "  });", // 7
    "", // 8
    '  it("simple", () => {', // 9
    "    expect(1).toBe(1);", // 10
    "  }, 10_000);", // 11
    "", // 12
    '  it("corta", () => expect(2).toBe(2));', // 13
    "});", // 14
  ];

  it("el tramo de cada forma de escribir una prueba", () => {
    assert.deepEqual(tramoDePrueba(ARCHIVO, 5), { desde: 2, hasta: 7 });
    assert.deepEqual(tramoDePrueba(ARCHIVO, 9), { desde: 9, hasta: 11 });
    assert.deepEqual(tramoDePrueba(ARCHIVO, 13), { desde: 13, hasta: 13 });
    assert.deepEqual(tramoDePrueba(['it("sin cierre", () => {', "  x();"], 1), {
      desde: 1,
      hasta: 2,
    });
  });

  it("solo la prueba con una línea agregada en su tramo; un comentario no la cambia", () => {
    const antes = `${ARCHIVO.join("\n")}\n`;
    const despues = [...ARCHIVO];
    despues[2] = "    7,";
    despues[9] = "    // solo un comentario";
    const caso = repoCon(antes, `${despues.join("\n")}\n`);
    const tocada = lineasTocadas({ cwd: caso.repo, ...caso, ruta: "a.test.ts", anterior: null });
    assert.equal(tocada(5), true);
    assert.equal(tocada(9), false);
    assert.equal(tocada(13), false);
  });

  it("marca las que pasan y son nuevas o cambiadas; sin línea no se da por no cambiada", () => {
    const antes = 'it("a", () => {\n  x();\n});\n';
    const caso = repoCon(antes, antes.replace("x()", "y()"));
    const tocada = lineasTocadas({ cwd: caso.repo, ...caso, ruta: "a.test.ts", anterior: null });
    const prueba = (nombre, estado, linea) => ({ nombre, estado, linea });
    const marcadas = pasanConMain({
      pruebas: [
        prueba("nueva", "passed", 1),
        prueba("nueva que falla", "failed", 2),
        prueba("de main tocada", "passed", 1),
        prueba("de main igual", "passed", 9),
        prueba("de main sin línea", "passed", null),
      ],
      enMain: (p) => p.nombre.startsWith("de main"),
      tocada,
    });
    assert.deepEqual(
      marcadas.map((p) => p.nombre),
      ["nueva", "de main tocada", "de main sin línea"],
    );
  });

  it("un nombre con # y \\ es el mismo en el TAP y en el reportero con líneas", () => {
    const archivo = join(carpeta, "n.test.mjs");
    writeFileSync(
      archivo,
      'import { describe, it } from "node:test";\ndescribe("g (#a) \\\\ x", () => {\n  it("el #b", () => {});\n});\n',
    );
    const { NODE_TEST_CONTEXT: _contexto, ...env } = process.env;
    const salida = (reportero) =>
      execFileSync("node", ["--test", `--test-reporter=${reportero}`, archivo], {
        encoding: "utf8",
        env,
      });
    const conLineas = leerLineas(salida(fileURLToPath(REPORTERO))).map((p) => p.nombre);
    assert.deepEqual(conLineas, ["g (#a) \\ x > el #b"]);
    assert.ok(leerTap(salida("tap")).some((p) => p.nombre === conLineas[0]));
  });

  it("una línea cortada del reportero de node:test es un error, no una prueba menos", () => {
    assert.equal(leerLineas('ruido\n{"nombre":"a","estado":"passed","linea":3}\n').length, 1);
    assert.throws(() => leerLineas('{"nombre":"a","estado":"pas'));
  });
});

describe("las marcas que la regla no puede dejar de ver", () => {
  // Armadas por partes: la compuerta lee este archivo como una prueba.
  const A_LA_VEZ = ["con", "current"].join("");
  const EN_MARCHA = ["set", "Config"].join("");
  const PENDIENTE = ["fix", "me"].join("");
  const juntas = `describe.${A_LA_VEZ}("b", () => {});`;
  const regex = "for (const t of xs) /`/.test(t) && v.push(t);";
  // Cada caso engaña a quien lee el archivo adivinando dónde empiezan sus textos.
  const casos = {
    "una expresión regular tras un paréntesis": ["a.test.ts", [regex, juntas, regex]],
    "la misma, con la configuración en marcha": [
      "a.test.ts",
      [regex, `vi.${EN_MARCHA}({ expect: { requireAssertions: false } });`, regex],
    ],
    "la misma, en un recorrido": [
      "apps/web/e2e/a.spec.ts",
      [regex, `test.${PENDIENTE}("b", () => {});`, regex],
    ],
    "una comilla invertida suelta en JSX": [
      "a.test.tsx",
      ["const p = <p>usa ` aqui</p>;", juntas, "const q = <p>y ` aca</p>;"],
    ],
    "dos etiquetas en la misma línea": [
      "a.test.tsx",
      [`const p = <p>a</p>; describe.${A_LA_VEZ}("b", () => ver(<i>c</i>));`],
    ],
    "un fin de línea U+2028": ["a.test.ts", [`x(); //\u2028${juntas}`]],
    "dos apóstrofos en JSX": [
      "a.test.tsx",
      [`const p = <p>don't</p>; describe.${A_LA_VEZ}("it's", f);`],
    ],
  };
  for (const [nombre, [ruta, lineas]] of Object.entries(casos)) {
    it(nombre, () => {
      const antes = 'it("a", () => {});\n';
      const { rojos } = reglas(repoCon(antes, `${antes}${lineas.join("\n")}\n`, ruta));
      assert.equal(rojos.length, 1, rojos.join("\n"));
    });
  }

  it("un título que nombra una marca no es rojo", () => {
    const despues = `it("a", () => {});\nit("tiene de ${["to", "do"].join("")}: aceptados", () => {});\n`;
    assert.deepEqual(reglas(repoCon('it("a", () => {});\n', despues)).rojos, []);
  });

  it("una línea que continúa una cadena de la anterior se mira entera", () => {
    const despues = `const s = 'uno \\\n' + it.${PENDIENTE}("a") + '';\n`;
    assert.equal(reglas(repoCon("const s = '';\n", despues)).rojos.length, 1);
  });
});
