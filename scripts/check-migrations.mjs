// Verificación de deriva: el esquema escrito en código y las migraciones versionadas deben
// coincidir. Revisa el diario de migraciones, genera las migraciones a partir del esquema y
// falla si aparece algo nuevo.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";

/**
 * Problemas del diario. Las migraciones se aplican por la fecha anotada en el diario: una con
 * fecha anterior a la última ya aplicada se salta en silencio. Por eso las fechas tienen que ir
 * en el mismo orden que los números, y cada archivo SQL tiene que estar en el diario.
 */
export function journalProblems(entries, sqlFiles) {
  const problems = [];
  entries.forEach((entry, i) => {
    if (entry.idx !== i) problems.push(`${entry.tag}: su número en el diario no es ${i}`);
    const previous = entries[i - 1];
    if (previous && entry.when <= previous.when) {
      problems.push(
        `${entry.tag}: su fecha en el diario no es posterior a la de ${previous.tag}; en una base que ya aplicó ${previous.tag} no se aplicaría. Vuelve a generarla.`,
      );
    }
  });
  const tags = new Set(entries.map((e) => e.tag));
  const files = new Set(sqlFiles.map((f) => f.replace(/\.sql$/, "")));
  for (const tag of tags)
    if (!files.has(tag)) problems.push(`${tag}: está en el diario sin su archivo SQL`);
  for (const file of files)
    if (!tags.has(file)) problems.push(`${file}.sql: no está en el diario, no se aplicaría`);
  return problems;
}

if (llamadoDirecto(import.meta.url)) {
  const dbDir = fileURLToPath(new URL("../packages/db", import.meta.url));
  const status = () =>
    execFileSync(
      "git",
      ["ls-files", "--others", "--modified", "--exclude-standard", "--", "drizzle"],
      {
        cwd: dbDir,
        encoding: "utf8",
      },
    );

  const before = status();
  if (before.trim() !== "") {
    console.error(
      `Hay cambios sin agregar a git en las migraciones; agrégalos antes de verificar:\n${before}`,
    );
    process.exit(1);
  }
  const journal = JSON.parse(readFileSync(join(dbDir, "drizzle/meta/_journal.json"), "utf8"));
  const sqlFiles = readdirSync(join(dbDir, "drizzle")).filter((f) => f.endsWith(".sql"));
  const problems = journalProblems(journal.entries, sqlFiles);
  if (problems.length > 0) {
    console.error(`Diario de migraciones roto:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  execFileSync("pnpm", ["exec", "drizzle-kit", "check"], { cwd: dbDir, stdio: "inherit" });
  execFileSync("pnpm", ["exec", "drizzle-kit", "generate", "--name", "drift"], {
    cwd: dbDir,
    stdio: "inherit",
  });
  const after = status();
  if (after.trim() !== "") {
    execFileSync("git", ["checkout", "--", "drizzle"], { cwd: dbDir });
    execFileSync("git", ["clean", "-fq", "--", "drizzle"], { cwd: dbDir });
    console.error(
      `Deriva: el esquema cambió sin su migración. Corre "pnpm --filter @mixto/db db:generate" y guarda el resultado.\n${after}`,
    );
    process.exit(1);
  }
  console.log("Migraciones: el diario está en orden y el esquema coincide con las migraciones.");
}
