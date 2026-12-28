// Pone en este clon, y solo en él, con qué nombre y correo se guardan los commits y un freno que
// corta la subida de los que lleven otro correo (ADR 0277). No toca la configuración general de git.
//
//   node scripts/instalar-freno-de-autoria.mjs --nombre "<nombre>" --correo <correo>
//
// Se puede correr de nuevo: deja al día el freno y cambia el correo permitido del clon.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { llamadoDirecto } from "../deploy/llamado-directo.mjs";
import { missingPrivateList, readPrivateHashes, sha256, words } from "./check-agnostic.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const FOLDER = "mixto-freno-de-autoria";
// `exec` deja como resultado el de node; sin node, el de "no se encontró", que también corta.
const HOOK = `#!/bin/sh
# ${FOLDER}: lo escribe scripts/instalar-freno-de-autoria.mjs (ADR 0277).
exec node "$(dirname "$0")/${FOLDER}/pre-push.mjs" "$@"
`;

export function install({ repo, name, email, privateHashes = [] }) {
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  if (name.trim() === "") throw new Error("Falta --nombre");
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email)) throw new Error("--correo no es un correo");
  const forbidden = new Set(privateHashes);
  if ([...words(`${name} ${email}`)].some((word) => forbidden.has(sha256(word)))) {
    throw new Error("El nombre o el correo llevan una palabra prohibida");
  }
  const hooks = resolve(repo, git("rev-parse", "--git-path", "hooks"));
  const own = join(resolve(repo, git("rev-parse", "--git-common-dir")), "hooks");
  mkdirSync(own, { recursive: true });
  // Con `core.hooksPath` git mira otra carpeta, quizá compartida con otros proyectos.
  if (!existsSync(hooks) || realpathSync(hooks) !== realpathSync(own)) {
    throw new Error(
      "git usa otra carpeta de ganchos (core.hooksPath): el freno quedaría puesto sin correr. " +
        "Decide si se quita en este clon o si el freno se llama desde allá.",
    );
  }
  const hook = join(own, "pre-push");
  if (existsSync(hook) && !readFileSync(hook, "utf8").includes(FOLDER)) {
    throw new Error("Ya hay un gancho pre-push que no es este: no se reemplaza");
  }
  const folder = join(own, FOLDER);
  mkdirSync(folder, { recursive: true });
  copyFileSync(join(HERE, "ganchos/pre-push.mjs"), join(folder, "pre-push.mjs"));
  const list = JSON.parse(readFileSync(join(HERE, "ganchos/permitidos.json"), "utf8"));
  const correos = [...new Set([...list.correos, email.toLowerCase()])];
  writeFileSync(
    join(folder, "permitidos.json"),
    `${JSON.stringify({ correos, dominios: list.dominios }, null, 2)}\n`,
  );
  writeFileSync(hook, HOOK);
  chmodSync(hook, 0o755);
  git("config", "--local", "user.name", name);
  git("config", "--local", "user.email", email);
}

if (llamadoDirecto(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: { nombre: { type: "string" }, correo: { type: "string" } },
    });
    const privateHashes = readPrivateHashes(HERE, process.env);
    install({
      repo: process.cwd(),
      name: values.nombre ?? "",
      email: values.correo ?? "",
      privateHashes,
    });
    console.log("Listo: este clon guarda con ese nombre y correo, y no deja subir otros.");
    if (missingPrivateList(privateHashes, process.env)) {
      console.error(
        "Aviso: sin la lista privada de palabras prohibidas no se comprobó que ese nombre y ese " +
          "correo se puedan publicar. Míralos: son los que verá cualquiera.",
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
