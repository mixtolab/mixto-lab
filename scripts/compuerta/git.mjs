// Lo mínimo de git que necesita la compuerta. Todo lee de objetos de git (main y la punta), nunca
// de lo que haya en el disco del PR: el disco puede traer cualquier cosa.
import { execFileSync, spawnSync } from "node:child_process";

export function git(cwd, args, { tolerar = false } = {}) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0 && !tolerar) {
    // Sin estado, git ni terminó: no se pudo lanzar, o su salida pasó el tope.
    const motivo = (r.stderr || "").trim() || r.error?.message || `salió con ${r.status}`;
    throw new Error(`git ${args.join(" ")}: ${motivo}`);
  }
  return r.status === 0 ? r.stdout : null;
}

/** Una ruta es una ruta: sin esto, `app/[id]/a.ts` es para git un patrón que calza otros archivos. */
const LITERAL = "--literal-pathspecs";

/**
 * El contenido de un archivo en una revisión, o null si no existe ahí. «No existe» lo dice el árbol
 * de la revisión; si el árbol o el contenido no se pueden leer, es un error y no un null: una regla
 * que cuenta cero porque no leyó daría verde sin haber mirado (K14).
 */
export function mostrar(cwd, ref, ruta) {
  if (git(cwd, [LITERAL, "ls-tree", "-z", ref, "--", ruta]) === "") return null;
  return git(cwd, ["show", `${ref}:${ruta}`]);
}

/** Las rutas de todos los archivos de una revisión. */
export function archivos(cwd, ref) {
  return git(cwd, ["ls-tree", "-r", "--name-only", "-z", ref]).split("\0").filter(Boolean);
}

/**
 * Qué cambió entre main y la punta: `{ estado, ruta, anterior }`. `A` agregado, `M` cambiado, `D`
 * borrado, `R` renombrado o movido (con `anterior`). Los renombrados salen de `git diff -M`.
 */
export function cambios(cwd, main, punta) {
  const salida = git(cwd, ["diff", "--name-status", "-M", "-z", main, punta]);
  const partes = salida.split("\0").filter((x) => x !== "");
  const lista = [];
  for (let i = 0; i < partes.length; ) {
    const estado = partes[i++];
    if (estado.startsWith("R") || estado.startsWith("C")) {
      lista.push({ estado: "R", anterior: partes[i++], ruta: partes[i++] });
    } else {
      lista.push({ estado: estado[0], ruta: partes[i++], anterior: null });
    }
  }
  return lista;
}

/**
 * El diff de un archivo, en sus trozos. Se pide como texto: sin esto, un `.gitattributes` del PR
 * (`*.test.ts -diff`) o un byte nulo lo dejan en «Binary files differ», sin una sola línea que mirar.
 */
function diffDe(cwd, main, punta, ruta, anterior) {
  const rutas = anterior && anterior !== ruta ? [anterior, ruta] : [ruta];
  return git(cwd, [
    LITERAL,
    "diff",
    "-U0",
    "-M",
    "--text",
    "--no-ext-diff",
    "--no-textconv",
    main,
    punta,
    "--",
    ...rutas,
  ]);
}

/**
 * Las líneas de un diff con su signo y, en las agregadas, su número en la punta. Las cabeceras
 * (`+++`, `---`) van antes del primer trozo: dentro de un trozo, una línea que empiece así es del
 * archivo.
 */
function lineasDeDiff(salida) {
  const lineas = [];
  let numero = 0;
  let enTrozo = false;
  for (const linea of salida.split("\n")) {
    const trozo = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(linea);
    if (trozo) {
      numero = Number(trozo[1]);
      enTrozo = true;
    } else if (linea.startsWith("diff --git ")) {
      enTrozo = false;
    } else if (enTrozo && linea.startsWith("+")) {
      lineas.push({ signo: "+", numero, texto: linea.slice(1) });
      numero += 1;
    } else if (enTrozo && linea.startsWith("-")) {
      lineas.push({ signo: "-", texto: linea.slice(1) });
    }
  }
  return lineas;
}

/** Las líneas agregadas por el PR en un archivo, con su número de línea en la punta. */
export function lineasAgregadas(cwd, main, punta, ruta, anterior = null) {
  return lineasDeDiff(diffDe(cwd, main, punta, ruta, anterior))
    .filter((linea) => linea.signo === "+")
    .map(({ numero, texto }) => ({ numero, texto }));
}

/** Las líneas quitadas por el PR en un archivo. */
export function lineasQuitadas(cwd, main, punta, ruta, anterior = null) {
  return lineasDeDiff(diffDe(cwd, main, punta, ruta, anterior))
    .filter((linea) => linea.signo === "-")
    .map((linea) => linea.texto);
}

/** Saca los archivos de una revisión a una carpeta, sin la carpeta `.git`. */
export function extraer(cwd, ref, destino) {
  execFileSync("sh", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "sh", cwd, ref, destino], {
    stdio: ["ignore", "ignore", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function resolver(cwd, ref) {
  return git(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]).trim();
}

export function esAncestro(cwd, ancestro, punta) {
  return git(cwd, ["merge-base", "--is-ancestor", ancestro, punta], { tolerar: true }) !== null;
}

export function sucio(cwd) {
  return git(cwd, ["status", "--porcelain", "--untracked-files=no"]).trim() !== "";
}
