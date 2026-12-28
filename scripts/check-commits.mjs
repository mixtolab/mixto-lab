// Busca palabras prohibidas en lo que un commit dice fuera de sus archivos: nombre y correo de quien
// lo escribió y de quien lo guardó, y su mensaje (ADR 0277). `check-agnostic.mjs` mira los archivos.
//
//   node scripts/check-commits.mjs <desde> <hasta>
//
// Revisa los commits de `hasta` que `desde` no tiene. Si `desde` no existe (la primera subida de una
// rama, o una historia reescrita), revisa toda la historia de `hasta`: de más, nunca de menos.
// La lista privada entra igual que en `check-agnostic.mjs` (ADR 0216 y 0260). Ningún aviso repite la
// palabra. En GitHub Actions dice solo cuántos commits: el registro de un repo público lo lee cualquiera,
// y con el commit y el campo se adivina qué palabra está en la lista. El detalle sale al correrlo en un
// equipo.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { missingPrivateList, readPrivateHashes, sha256, words } from "./check-agnostic.mjs";

const FIELDS = [
  "nombre del autor",
  "correo del autor",
  "nombre de quien lo guardó",
  "correo de quien lo guardó",
  "mensaje",
];

export function checkCommits(repo, from, to, blockedHashes) {
  const known = spawnSync("git", ["cat-file", "-e", `${from}^{commit}`], { cwd: repo });
  const range = known.status === 0 ? [to, "--not", from] : [to];
  const log = spawnSync(
    "git",
    [
      "--no-replace-objects",
      "-c",
      "log.showSignature=false",
      "log",
      "-z",
      "--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B",
      ...range,
    ],
    { cwd: repo, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 },
  );
  // Lo que git alcanzó a decir no viaja en el error: trae nombres, correos y mensajes.
  if (log.status !== 0) throw new Error("git no pudo leer los commits: no se revisó nada");
  const out = log.stdout;
  const values = out === "" ? [] : out.split("\0");
  const size = FIELDS.length + 1;
  const blocked = new Set(blockedHashes);
  const problems = [];
  for (let i = 0; i + size <= values.length; i += size) {
    const commit = (values[i] ?? "").slice(0, 12);
    FIELDS.forEach((field, n) => {
      const found = [...words(values[i + n + 1] ?? "")].some((word) => blocked.has(sha256(word)));
      if (found) problems.push(`commit ${commit}: ${field}`);
    });
  }
  return { commits: Math.floor(values.length / size), problems };
}

if (llamadoDirecto(import.meta.url)) {
  const [from, to] = process.argv.slice(2);
  if (!from || !to) {
    console.error("Uso: node scripts/check-commits.mjs <desde> <hasta>");
    process.exit(2);
  }
  const here = fileURLToPath(new URL(".", import.meta.url));
  const config = JSON.parse(readFileSync(join(here, "agnostic.config.json"), "utf8"));
  const privateHashes = readPrivateHashes(here, process.env);
  const missing = missingPrivateList(privateHashes, process.env);
  if (missing) console.error(`Aviso: ${missing.mensaje}`);
  let result = { commits: 0, problems: [] };
  try {
    result = checkCommits(process.cwd(), from, to, [...config.blockedHashes, ...privateHashes]);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const { commits, problems } = result;
  if (problems.length > 0) {
    const inPublic = process.env.GITHUB_ACTIONS === "true";
    const total = new Set(problems.map((p) => p.split(":")[0])).size;
    console.error(
      inPublic
        ? `Hay ${total} commits con una palabra prohibida. Cuáles son: corre este control en un equipo que tenga la lista.`
        : `Commits con una palabra prohibida:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  }
  if (problems.length > 0 || missing?.falla) process.exit(1);
  console.log(`Commits: ${commits} revisados, sin problemas.`);
}
