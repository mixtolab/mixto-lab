// Lo que una guía viva nombra existe en el repo (clase K6b, ADR 0140).
//
// Uso: node scripts/check-guides.mjs
// Mira nombres, no frases, en tres cosas:
// - rutas: los enlaces relativos y, dentro de código (`así` o en un bloque), lo que empieza con una
//   carpeta de la raíz (`RAICES`). `<algo>` y `*` valen por cualquier nombre: tiene que haber al
//   menos un archivo que calce.
// - comandos: cada `pnpm <guion>` escrito como código es un guion del `package.json` de la raíz, o
//   del paquete que nombra `--filter`; y ese paquete existe.
// - variables: cada nombre `ASI_CON_GUIONES` escrito como código aparece en el código o la
//   configuración del repo (sin contar comentarios de código, pruebas ni documentos).
// También da rojo si no puede mirar (K14): una guía o un `package.json` que no se lee, una carpeta
// de guías vacía, un bloque o una comilla de código sin cerrar, o ningún nombre que mirar.
import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { sinComentarios } from "./check-advisory-locks.mjs";

/** Las guías vivas: archivos sueltos y carpetas de las que se miran todos los `.md`. */
export const GUIAS = {
  archivos: [
    // Lo primero que lee quien llega al repo: dice cómo se instala y cómo se prueba.
    "README.md",
    "docs/instalacion.md",
    // Quien instala lo usa para saber qué llaves hay y cómo se rotan (ADR 0113).
    "docs/seguridad/inventario-de-llaves.md",
  ],
  carpetas: ["docs/despliegue", "docs/conectores"],
};

/**
 * Rutas que una instalación o un build crean: están en `.gitignore` (lo comprueba la prueba) y no
 * se buscan en disco, para que el resultado no dependa de si en esta copia ya se construyó.
 */
export const GENERADOS = new Map([
  ["apps/web/.next", "lo que deja `pnpm build`"],
  ["apps/web/src/server/connectors.generated.ts", "se genera en cada build y prueba (ADR 0081)"],
  ["deploy/server/.env", "lo escribe `deploy/server/install.sh`"],
  ["deploy/server/backups", "los respaldos de una instalación"],
]);

const EJEMPLO = "el conector de ejemplo que la guía hace crear a quien la sigue";

/**
 * Nombres que una guía escribe a propósito y el repo no tiene, con su razón: `guía → nombre →
 * razón`. No se buscan; una excepción que ninguna guía usa da rojo.
 */
export const EXCEPCIONES = new Map([
  [
    "docs/conectores/guia.md",
    new Map([
      ["packages/connector-hojas-de-calculo", EJEMPLO],
      ["packages/connector-hojas-de-calculo/src/testing/harness.ts", EJEMPLO],
      ["@mixto/connector-hojas-de-calculo", EJEMPLO],
    ]),
  ],
  [
    "docs/despliegue/serverless.md",
    new Map([["deploy/examples/", "dice dónde irán los ejemplos por plataforma cuando los haya"]]),
  ],
]);

const RAICES = ["apps/", "packages/", "deploy/", "scripts/", "docs/", ".github/"];
const DE_CODIGO = ["apps", "packages", "deploy", "scripts", ".github"];
const SIN_MIRAR = new Set([
  ...["node_modules", ".next", "dist", "build", ".turbo", "coverage", "out"],
  // Lo que dejan los recorridos y una instalación: solo está en algunas copias.
  ...["playwright-report", "test-results", "backups"],
]);
/** Los `.env` de una copia tienen sus secretos: no se abren. */
const ENV_LOCAL = /(^|\/)\.env(\.[^/]*)?$/;
/** Archivos donde un nombre escrito no prueba que algo lo use: documentos, ejemplos y pruebas. */
const NO_PRUEBA_USO =
  /\.md$|\.env\.example$|\.(test|spec)\.[cm]?[jt]sx?$|^scripts\/check-guides\.mjs$/;
const JS = /\.[cm]?[jt]sx?$/;
const VARIABLE = /(?<![\w-])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![\w-])/g;
/** Órdenes propias de pnpm: no son guiones de ningún `package.json`. */
const DE_PNPM = new Set(["add", "audit", "dlx", "install", "licenses", "list", "remove", "why"]);

/**
 * El código de una guía (`{ linea, texto }`, una entrada por línea de bloque o por tramo entre
 * comillas) y sus enlaces, con lo que no se pudo leer.
 */
export function partesDeGuia(texto) {
  const codigo = [];
  const enlaces = [];
  const ilegible = [];
  const lineas = texto.split("\n");
  let cerca = null;
  let parrafo = [];
  let inicio = 0;

  const cerrarParrafo = () => {
    if (parrafo.length === 0) return;
    const junto = parrafo.join("\n");
    const lineaDe = (indice) => inicio + junto.slice(0, indice).split("\n").length;
    const prosa = junto.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (todo, _, dentro, indice) => {
      codigo.push({ linea: lineaDe(indice), texto: dentro.replace(/\n\s*/g, " ") });
      return todo.replace(/[^\n]/g, " ");
    });
    const suelta = prosa.indexOf("`");
    if (suelta !== -1)
      ilegible.push({ linea: lineaDe(suelta), que: "comilla de código sin cerrar" });
    for (const m of prosa.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) {
      enlaces.push({ linea: lineaDe(m.index), destino: m[1] });
    }
    parrafo = [];
  };

  lineas.forEach((linea, i) => {
    const marca = /^\s*(```+|~~~+)/.exec(linea)?.[1];
    if (cerca !== null) {
      if (marca?.startsWith(cerca.marca)) cerca = null;
      else codigo.push({ linea: i + 1, texto: linea });
    } else if (marca !== undefined) {
      cerrarParrafo();
      cerca = { marca, linea: i + 1 };
    } else if (linea.trim() === "" || /^\s*(\||#|[-*] |\d+\. )/.test(linea)) {
      // Un título, una fila de tabla o un punto de lista cortan el párrafo.
      cerrarParrafo();
      if (linea.trim() !== "") {
        inicio = i;
        parrafo = [linea];
      }
    } else {
      if (parrafo.length === 0) inicio = i;
      parrafo.push(linea);
    }
  });
  cerrarParrafo();
  if (cerca !== null) ilegible.push({ linea: cerca.linea, que: "bloque de código sin cerrar" });
  return { codigo, enlaces, ilegible };
}

/** Las rutas del repo que nombra un trozo de código. */
export function rutasEn(texto) {
  const rutas = [];
  for (const palabra of texto.split(/[\s"'()[\]{},;=]+/)) {
    const limpia = palabra
      .replace(/^\.\//, "")
      .replace(/[.:]+$/, "")
      .replace(/(?::\d+(?:-\d+)?|#.*)$/, "");
    if (RAICES.some((raiz) => limpia.startsWith(raiz)) && !limpia.includes("…")) rutas.push(limpia);
  }
  return rutas;
}

/** Cada `pnpm …` de un trozo de código: `{ paquete, guion }`; `guion` nulo si no corre ninguno. */
export function comandosEn(texto) {
  const comandos = [];
  const sinNotas = texto.replace(/(^|\s)#.*$/, "");
  for (const trozo of sinNotas.split(/&&|\|\||[;|]/)) {
    const palabras = trozo.trim().split(/\s+/);
    for (let i = palabras.indexOf("pnpm"); i !== -1; i = -1) {
      let paquete = null;
      let guion = null;
      for (let j = i + 1; j < palabras.length; j += 1) {
        const p = palabras[j];
        if (p === "--filter" || p === "-F") {
          j += 1;
          paquete = palabras[j] ?? "";
        } else if (p.startsWith("--filter=")) paquete = p.slice("--filter=".length);
        else if (p.startsWith("-") || p === "run") continue;
        else {
          guion = p;
          break;
        }
      }
      if (guion === "exec" || DE_PNPM.has(guion)) guion = null;
      // `pnpm 10` es la versión del programa, no un guion.
      if (guion !== null && !/^[a-z][\w:.-]*$/i.test(guion)) guion = null;
      comandos.push({ paquete, guion });
    }
  }
  return comandos;
}

const patron = (nombre) => nombre.replace(/<[^>]*>/g, "*");

function existeRuta(raiz, ruta) {
  const buscada = patron(ruta);
  if (!buscada.includes("*")) return existsSync(join(raiz, buscada));
  return (
    globSync(buscada, { cwd: raiz, exclude: (n) => String(n).includes("node_modules") }).length > 0
  );
}

/** Los `package.json` de la raíz, de `apps/` y de `packages/`: nombre → guiones. */
function paquetes(raiz) {
  const leer = (ruta) => JSON.parse(readFileSync(join(raiz, ruta), "utf8"));
  const raizDelRepo = new Set(Object.keys(leer("package.json").scripts ?? {}));
  const porNombre = new Map();
  for (const ruta of globSync("{apps,packages}/*/package.json", { cwd: raiz })) {
    const { name, scripts } = leer(ruta);
    porNombre.set(name, new Set(Object.keys(scripts ?? {})));
  }
  return { raizDelRepo, porNombre };
}

function problemaDeComando({ paquete, guion }, { raizDelRepo, porNombre }) {
  if (paquete === null) {
    if (guion === null || raizDelRepo.has(guion)) return null;
    return `\`pnpm ${guion}\`: no hay un guion \`${guion}\` en el package.json de la raíz`;
  }
  const nombre = patron(paquete.replace(/^\.\.\.|\.\.\.$/g, ""));
  const forma = new RegExp(
    `^${nombre.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")}$`,
  );
  const calzan = [...porNombre].filter(([n]) => forma.test(n));
  if (calzan.length === 0) return `\`--filter ${paquete}\`: no hay ningún paquete con ese nombre`;
  if (guion === null || calzan.some(([, guiones]) => guiones.has(guion))) return null;
  return `\`pnpm --filter ${paquete} ${guion}\`: el paquete no tiene un guion \`${guion}\``;
}

function* archivosDeCodigo(raiz, dir) {
  for (const entrada of readdirSync(join(raiz, dir), { withFileTypes: true })) {
    const ruta = posix.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      if (!SIN_MIRAR.has(entrada.name)) yield* archivosDeCodigo(raiz, ruta);
    } else if (entrada.isFile() && !NO_PRUEBA_USO.test(ruta) && !ENV_LOCAL.test(ruta)) yield ruta;
  }
}

/** Todos los nombres `ASI_CON_GUIONES` que el código y la configuración del repo escriben. */
function variablesDelCodigo(raiz) {
  const nombres = new Set();
  for (const dir of DE_CODIGO) {
    if (!existsSync(join(raiz, dir))) continue;
    for (const ruta of archivosDeCodigo(raiz, dir)) {
      const texto = readFileSync(join(raiz, ruta), "utf8");
      const visto = JS.test(ruta) ? sinComentarios(texto, false) : texto;
      for (const m of visto.matchAll(VARIABLE)) nombres.add(m[0]);
    }
  }
  return nombres;
}

/** Lo que se miró en el repo en `raiz` y sus problemas, una línea por cada uno. */
export function revisarGuias(raiz, opciones = {}) {
  const { guias = GUIAS, excepciones = EXCEPCIONES, generados = GENERADOS } = opciones;
  const mirado = { guias: 0, rutas: 0, comandos: 0, variables: 0 };
  const problemas = [];
  const usadas = new Set();
  const generadosUsados = new Set();
  const noSeLee = (ruta, error) => problemas.push(`${ruta}:1: no se pudo leer: ${error.message}`);

  const lista = [...guias.archivos];
  for (const carpeta of guias.carpetas) {
    try {
      const dentro = readdirSync(join(raiz, carpeta), { recursive: true })
        .filter((nombre) => nombre.endsWith(".md"))
        .map((nombre) => posix.join(carpeta, nombre));
      if (dentro.length === 0) problemas.push(`${carpeta}:1: no tiene ninguna guía`);
      lista.push(...dentro.sort());
    } catch (error) {
      noSeLee(carpeta, error);
    }
  }

  let conocidos;
  let variables;
  try {
    conocidos = paquetes(raiz);
    variables = variablesDelCodigo(raiz);
  } catch (error) {
    noSeLee(error.path ?? "package.json", error);
    return { mirado, problemas };
  }

  for (const guia of lista) {
    let texto;
    try {
      texto = readFileSync(join(raiz, guia), "utf8");
    } catch (error) {
      noSeLee(guia, error);
      continue;
    }
    mirado.guias += 1;
    const { codigo, enlaces, ilegible } = partesDeGuia(texto);
    for (const { linea, que } of ilegible) problemas.push(`${guia}:${linea}: ${que}`);
    const marcar = (linea, que) => problemas.push(`${guia}:${linea}: ${que}`);
    const exceptuado = (nombre) => {
      if (!excepciones.get(guia)?.has(nombre)) return false;
      usadas.add(`${guia} ${nombre}`);
      return true;
    };
    const generada = (ruta) => {
      const base = [...generados.keys()].find((g) => ruta === g || ruta.startsWith(`${g}/`));
      if (base !== undefined) generadosUsados.add(base);
      return base !== undefined;
    };
    for (const { linea, destino } of enlaces) {
      if (/^([a-z][\w+.-]*:|#|\/)/i.test(destino)) continue;
      mirado.rutas += 1;
      const ruta = posix.join(dirname(guia), destino.replace(/#.*$/, ""));
      if (exceptuado(destino) || generada(ruta) || existsSync(join(raiz, ruta))) continue;
      marcar(linea, `el enlace \`${destino}\` no lleva a nada`);
    }
    for (const { linea, texto: trozo } of codigo) {
      for (const ruta of rutasEn(trozo)) {
        mirado.rutas += 1;
        if (exceptuado(ruta) || generada(ruta) || existeRuta(raiz, ruta)) continue;
        marcar(linea, `la ruta \`${ruta}\` no existe`);
      }
      for (const comando of comandosEn(trozo)) {
        mirado.comandos += 1;
        if (exceptuado(comando.paquete ?? `pnpm ${comando.guion}`)) continue;
        const problema = problemaDeComando(comando, conocidos);
        if (problema !== null) marcar(linea, problema);
      }
      for (const [nombre] of trozo.matchAll(VARIABLE)) {
        mirado.variables += 1;
        if (exceptuado(nombre) || variables.has(nombre)) continue;
        marcar(linea, `la variable \`${nombre}\` no aparece en el código del repo`);
      }
    }
  }

  for (const [guia, nombres] of excepciones) {
    for (const nombre of nombres.keys()) {
      if (!usadas.has(`${guia} ${nombre}`)) {
        problemas.push(`${guia}:1: la excepción de \`${nombre}\` ya no hace falta: quítala`);
      }
    }
  }
  for (const base of generados.keys()) {
    if (!generadosUsados.has(base)) {
      problemas.push(`${lista[0]}:1: ninguna guía nombra \`${base}\`: quítalo de GENERADOS`);
    }
  }
  for (const [clase, cuantos] of Object.entries(mirado)) {
    if (cuantos === 0) problemas.push(`${lista[0]}:1: no se miró nada de: ${clase}`);
  }
  return { mirado, problemas };
}

if (llamadoDirecto(import.meta.url)) {
  const { mirado, problemas } = revisarGuias(process.cwd());
  const resumen = `${mirado.guias} guías, ${mirado.rutas} rutas, ${mirado.comandos} comandos de pnpm y ${mirado.variables} variables`;
  if (problemas.length > 0) {
    console.error(`Las guías nombran cosas que el repo no tiene (se miraron ${resumen}):`);
    for (const problema of problemas) console.error(`  - ${problema}`);
    process.exit(1);
  }
  console.log(`Guías al día: ${resumen}.`);
}
