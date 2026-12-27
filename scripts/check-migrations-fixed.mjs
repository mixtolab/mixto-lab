// Una migración que ya está en main no se edita, no se borra y no se renombra (ADR 0048).
// Drizzle aplica por la fecha del diario y no compara el contenido: una base que ya aplicó la
// versión vieja nunca ve la nueva.
//
// Uso: node scripts/check-migrations-fixed.mjs <commit base>
// Falla si, contra ese commit:
//   - un .sql de packages/db/drizzle/ se cambió, se borró o se renombró;
//   - una entrada de meta/_journal.json que ya estaba en la base cambió o se movió.
// Sumar .sql, fotos del esquema y entradas al final del diario está bien. Las fotos viejas
// (meta/NNNN_snapshot.json) no se miran, a propósito: no cambian lo que se aplica y una versión
// nueva de drizzle-kit puede reescribirlas.
// Si el commit base no existe en la copia, falla con un mensaje que lo dice: nunca pasa en silencio.
// Compara contra el árbol de trabajo, así que también atrapa lo que aún no se guardó en un commit.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

const DIR = "packages/db/drizzle";
const JOURNAL = `${DIR}/meta/_journal.json`;

export class BaseInexistente extends Error {}

const git = (cwd, args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** Forma estable de una entrada: no depende del orden de sus claves. */
function canonico(valor) {
  if (Array.isArray(valor)) return `[${valor.map(canonico).join(",")}]`;
  if (valor !== null && typeof valor === "object") {
    return `{${Object.keys(valor)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonico(valor[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(valor);
}

/** Entradas del diario que estaban en la base y hoy cambiaron, se movieron o faltan. */
export function entradasRotas(antes, ahora) {
  return antes.filter((e, i) => ahora[i] === undefined || canonico(e) !== canonico(ahora[i]));
}

/** Problemas contra `base`. Lanza BaseInexistente si el commit no está en la copia. */
export function problemasDeMigracionesFijas(base, cwd) {
  try {
    git(cwd, ["rev-parse", "--verify", "--quiet", `${base}^{tree}`]);
  } catch {
    throw new BaseInexistente(
      `El commit base "${base}" no existe en esta copia del repo; no se puede comprobar. ` +
        `Trae la historia (git fetch, o fetch-depth: 0 en actions/checkout) y vuelve a correr.`,
    );
  }
  const problemas = [];

  const salida = git(cwd, ["diff", "--name-status", "--no-renames", "-z", base, "--", DIR]);
  const partes = salida.split("\0");
  for (let i = 0; i + 1 < partes.length; i += 2) {
    const estado = partes[i];
    const ruta = partes[i + 1];
    if (ruta.endsWith(".sql") && estado !== "A") {
      const que = estado === "D" ? "se borró o se renombró" : "se cambió";
      problemas.push(`${ruta}: ya estaba en la base y ${que}`);
    }
  }

  let antes = [];
  try {
    git(cwd, ["cat-file", "-e", `${base}:${JOURNAL}`]);
    antes = JSON.parse(git(cwd, ["show", `${base}:${JOURNAL}`])).entries;
  } catch (e) {
    if (e instanceof SyntaxError) throw e;
    // El diario no existía en la base: nada que proteger.
  }
  let ahora = [];
  let ilegible = false;
  const ruta = join(cwd, JOURNAL);
  if (existsSync(ruta)) {
    try {
      ahora = JSON.parse(readFileSync(ruta, "utf8")).entries;
    } catch {
      ilegible = true;
    }
  }
  if (ilegible) problemas.push(`${JOURNAL}: no se puede leer`);
  for (const e of entradasRotas(antes, ahora ?? [])) {
    problemas.push(
      `${JOURNAL}: la entrada ${e.tag} ya estaba en la base y cambió, se movió o falta`,
    );
  }
  return problemas;
}

if (llamadoDirecto(import.meta.url)) {
  const base = process.argv[2];
  if (!base) {
    console.error("Falta el commit base: node scripts/check-migrations-fixed.mjs <commit base>");
    process.exit(1);
  }
  try {
    const cwd = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
    const problemas = problemasDeMigracionesFijas(base, cwd);
    if (problemas.length > 0) {
      console.error(
        `Migraciones que ya están en ${base} y no se pueden tocar (ADR 0048). ` +
          `El arreglo va en una migración nueva:\n${problemas.map((p) => `  - ${p}`).join("\n")}`,
      );
      process.exit(1);
    }
    console.log(`Migraciones de ${base} sin tocar.`);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
