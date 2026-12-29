// Puts in this clone, and only in it, the name and email commits are recorded with and a guard that
// cuts the push of those that carry another email (ADR 0277). It does not touch git's global configuration.
//
//   node scripts/install-authorship-guard.mjs --nombre "<name>" --correo <email>
//
// It can be run again: it brings the guard up to date and changes the clone's allowed email.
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
import { calledDirectly } from "../deploy/direct-call.mjs";
import { missingPrivateList, readPrivateHashes, sha256, words } from "./check-agnostic.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const FOLDER = "mixto-freno-de-autoria";
// `exec` leaves node's result as the result; without node, that of "not found", which also cuts.
const HOOK = `#!/bin/sh
# ${FOLDER}: written by scripts/install-authorship-guard.mjs (ADR 0277).
exec node "$(dirname "$0")/${FOLDER}/pre-push.mjs" "$@"
`;

export function install({ repo, name, email, privateHashes = [] }) {
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  if (name.trim() === "") throw new Error("--nombre is missing");
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email)) throw new Error("--correo is not an email");
  const forbidden = new Set(privateHashes);
  if ([...words(`${name} ${email}`)].some((word) => forbidden.has(sha256(word)))) {
    throw new Error("The name or the email carry a forbidden word");
  }
  const hooks = resolve(repo, git("rev-parse", "--git-path", "hooks"));
  const own = join(resolve(repo, git("rev-parse", "--git-common-dir")), "hooks");
  mkdirSync(own, { recursive: true });
  // With `core.hooksPath` git looks at another folder, perhaps shared with other projects.
  if (!existsSync(hooks) || realpathSync(hooks) !== realpathSync(own)) {
    throw new Error(
      "git uses another hooks folder (core.hooksPath): the guard would be put there without running. " +
        "Decide whether to remove it in this clone or whether the guard is called from there.",
    );
  }
  const hook = join(own, "pre-push");
  if (existsSync(hook) && !readFileSync(hook, "utf8").includes(FOLDER)) {
    throw new Error("There is already a pre-push hook that is not this one: it is not replaced");
  }
  const folder = join(own, FOLDER);
  mkdirSync(folder, { recursive: true });
  copyFileSync(join(HERE, "hooks/pre-push.mjs"), join(folder, "pre-push.mjs"));
  const list = JSON.parse(readFileSync(join(HERE, "hooks/allowed.json"), "utf8"));
  const correos = [...new Set([...list.correos, email.toLowerCase()])];
  writeFileSync(
    join(folder, "allowed.json"),
    `${JSON.stringify({ correos, dominios: list.dominios }, null, 2)}\n`,
  );
  writeFileSync(hook, HOOK);
  chmodSync(hook, 0o755);
  git("config", "--local", "user.name", name);
  git("config", "--local", "user.email", email);
}

if (calledDirectly(import.meta.url)) {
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
    console.log(
      "Done: this clone records with that name and email, and does not let others be pushed.",
    );
    if (missingPrivateList(privateHashes, process.env)) {
      console.error(
        "Notice: without the private list of forbidden words it was not checked that that name and that " +
          "email can be published. Look at them: they are what anyone will see.",
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
