// El freno que no deja subir un correo que no va, y el control que mira los commits (ADR 0277).
// Cada prueba usa git de verdad: un clon, un destino y un `git push`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { sha256 } from "./check-agnostic.mjs";

const INSTALL = fileURLToPath(new URL("./instalar-freno-de-autoria.mjs", import.meta.url));
const CHECK = fileURLToPath(new URL("./check-commits.mjs", import.meta.url));
const OWN = "ana@users.noreply.github.com";
const WORK = "ana@empresa.com";
const root = realpathSync(mkdtempSync(join(tmpdir(), "autoria-")));
after(() => rmSync(root, { recursive: true, force: true }));

// Sin nada de donde corre: ni su correo, ni su lista, ni sus ganchos, ni si es GitHub (ahí el control
// dice menos, y la prueba que lo mira lo pone ella).
const FROM_OUTSIDE = /^(GIT_|GITHUB_|MIXTO_)/;
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !FROM_OUTSIDE.test(key)),
);
const globalConfig = join(root, "gitconfig");
writeFileSync(
  globalConfig,
  `[user]\n\tname = Ana\n\temail = ${WORK}\n[init]\n\tdefaultBranch = main\n`,
);
const ENV = { ...clean, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" };

const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" }).trim();
const run = (cwd, args, env = {}) =>
  spawnSync(process.execPath, args, { cwd, env: { ...ENV, ...env }, encoding: "utf8" });
const push = (cwd, ...args) =>
  spawnSync("git", ["push", ...args], { cwd, env: ENV, encoding: "utf8" });
const commit = (cwd, message, env = {}) => {
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", message], {
    cwd,
    env: { ...ENV, ...env },
  });
  return git(cwd, "rev-parse", "HEAD");
};
const install = (cwd, email = OWN, env = {}) =>
  run(cwd, [INSTALL, "--nombre", "Ana", "--correo", email], env);

/** Un destino con un commit y su clon. */
function pair(name) {
  const target = join(root, `${name}.git`);
  const clone = join(root, name);
  git(root, "init", "-q", "--bare", target);
  git(root, "clone", "-q", target, clone);
  commit(clone, "primero", { GIT_AUTHOR_EMAIL: OWN, GIT_COMMITTER_EMAIL: OWN });
  git(clone, "push", "-q", "origin", "HEAD:main");
  git(clone, "fetch", "-q");
  return { target, clone };
}

test("instalado, el clon guarda con su correo y sube; la configuración general no cambia", () => {
  const { target, clone } = pair("normal");
  const before = readFileSync(globalConfig, "utf8");
  const done = install(clone);
  assert.equal(done.status, 0, done.stderr);
  const last = commit(clone, "segundo");
  assert.equal(git(clone, "log", "-1", "--format=%ae %ce"), `${OWN} ${OWN}`);
  const pushed = push(clone, "origin", "HEAD:main");
  assert.equal(pushed.status, 0, pushed.stderr);
  assert.equal(git(target, "rev-parse", "main"), last);
  assert.equal(readFileSync(globalConfig, "utf8"), before);
  // Sin la lista privada no pudo comprobar el correo elegido, y lo dice.
  assert.match(done.stderr, /sin la lista privada/);
  const checked = install(clone, OWN, { MIXTO_BLOCKED_HASHES: sha256("empresa") });
  assert.equal(checked.stderr, "");
});

const CASES = [
  ["autor", { GIT_AUTHOR_EMAIL: WORK }, "uno", /autor/],
  ["quien lo guardó", { GIT_COMMITTER_EMAIL: WORK }, "uno", /quien lo guardó/],
  ["mensaje", {}, `uno\n\nCo-authored-by: Ana <${WORK}>`, /mensaje/],
  ["correo vacío", { GIT_AUTHOR_EMAIL: "" }, "uno", /autor/],
  ["correo puesto como nombre", { GIT_AUTHOR_NAME: WORK }, "uno", /autor/],
  ["tilde antes de la arroba", {}, "uno\n\nCo-authored-by: José <josé@empresa.com>", /mensaje/],
];
for (const [name, env, message, expected] of CASES) {
  test(`corta la subida por: ${name}, sin repetir el correo`, () => {
    const { target, clone } = pair(`corta-${name.replaceAll(" ", "-")}`);
    assert.equal(install(clone).status, 0);
    const before = git(target, "rev-parse", "main");
    commit(clone, message, env);
    // Aunque el último commit esté bien, el de antes también se subiría.
    commit(clone, "otro");
    const pushed = push(clone, "origin", "HEAD:main");
    assert.notEqual(pushed.status, 0);
    assert.match(pushed.stderr, expected);
    assert.doesNotMatch(pushed.stderr, /empresa/);
    assert.equal(git(target, "rev-parse", "main"), before);
  });
}

test("una etiqueta anotada con otro correo no sube", () => {
  const { target, clone } = pair("etiqueta");
  assert.equal(install(clone).status, 0);
  execFileSync("git", ["tag", "-a", "v1", "-m", "uno"], {
    cwd: clone,
    env: { ...ENV, GIT_COMMITTER_EMAIL: WORK },
  });
  const pushed = push(clone, "origin", "v1");
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /etiqueta .*quien la puso/);
  assert.equal(git(target, "tag"), "");
});

test("lo que el destino ya tiene no frena; lo que solo tiene otro destino, sí", () => {
  const { target, clone } = pair("dos-destinos");
  // Otra persona subió con su correo: ya está afuera.
  const other = join(root, "otra-persona");
  git(root, "clone", "-q", target, other);
  commit(other, "de afuera");
  git(other, "push", "-q", "origin", "HEAD:main");
  assert.equal(install(clone).status, 0);
  git(clone, "pull", "-q", "origin", "main");
  commit(clone, "encima");
  const pushed = push(clone, "origin", "HEAD:main");
  assert.equal(pushed.status, 0, pushed.stderr);
  // El mismo clon, hacia un destino nuevo que no tiene nada: ahí ese commit sí saldría.
  const second = join(root, "segundo-destino.git");
  git(root, "init", "-q", "--bare", second);
  git(clone, "remote", "add", "nuevo", second);
  assert.notEqual(push(clone, "nuevo", "HEAD:main").status, 0);
  assert.notEqual(push(clone, second, "HEAD:main").status, 0);
});

/**
 * Un repo privado con historia hecha con el correo de trabajo, su clon, que lo conoce como `origin`,
 * y un repo público que solo tiene un commit limpio.
 */
function privateAndPublic(name) {
  const { target, clone } = pair(`${name}-privado`);
  commit(clone, "de antes del freno");
  git(clone, "push", "-q", "origin", "HEAD:main", "HEAD:tarea-vieja");
  git(clone, "fetch", "-q");
  const { target: published } = pair(`${name}-publico`);
  return { target, clone, published };
}
const SAME_NAME = [
  ["cambia de dirección", (clone, _, to) => git(clone, "remote", "set-url", "origin", to)],
  [
    "cambia de dirección y se baja lo nuevo",
    (clone, _, to) => {
      git(clone, "remote", "set-url", "origin", to);
      git(clone, "fetch", "-q", "origin");
    },
  ],
  [
    "baja de un repo y sube a otro",
    (clone, _, to) => git(clone, "remote", "set-url", "--push", "origin", to),
  ],
  [
    "git cambia la dirección al subir",
    (clone, from, to) => git(clone, "config", `url.${to}.pushInsteadOf`, from),
  ],
  [
    "git cambiaría la dirección al preguntarle",
    (clone, from, to) => {
      git(clone, "remote", "set-url", "origin", "atajo:repo");
      git(clone, "config", `url.${to}.pushInsteadOf`, "atajo:repo");
      git(clone, "config", `url.${from}.insteadOf`, to);
    },
  ],
  [
    "tiene por dirección el nombre de otro",
    (clone, from, to) => {
      symlinkSync(to, join(clone, "espejo"));
      git(clone, "remote", "set-url", "origin", "espejo");
      git(clone, "remote", "add", "espejo", from);
    },
  ],
];
for (const [name, change] of SAME_NAME) {
  test(`lo que el destino tiene se le pregunta a él: el mismo nombre ${name}`, () => {
    const { target, clone, published } = privateAndPublic(name.replaceAll(" ", "-"));
    change(clone, target, published);
    assert.equal(install(clone).status, 0);
    commit(clone, "nuevo, con el correo del clon");
    const pushed = push(clone, "origin", "HEAD:rama");
    assert.notEqual(pushed.status, 0);
    assert.match(pushed.stderr, /No se subió nada/);
    assert.doesNotMatch(git(published, "log", "--all", "--format=%ae"), /empresa/);
  });
}

test("si git falla a medias, ningún aviso repite un correo", () => {
  const { target, clone } = pair("falla-a-medias");
  assert.equal(install(clone).status, 0);
  const from = git(clone, "rev-parse", "HEAD");
  const lost = commit(clone, "uno", { GIT_AUTHOR_EMAIL: WORK });
  const last = commit(clone, "dos", { GIT_AUTHOR_EMAIL: WORK });
  rmSync(join(clone, ".git/objects", lost.slice(0, 2), lost.slice(2)));
  const pushed = push(clone, "origin", "HEAD:rama");
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /no se pudo revisar/);
  assert.equal(git(target, "branch", "--list", "rama"), "");
  const checked = run(clone, [CHECK, from, last], { MIXTO_BLOCKED_HASHES: sha256("empresa") });
  assert.equal(checked.status, 1);
  for (const { stdout, stderr } of [pushed, checked])
    assert.doesNotMatch(stdout + stderr, /empresa/);
});

test("frena desde una rama que no trae el guion y desde otro árbol del mismo clon", () => {
  const { clone } = pair("otro-arbol");
  assert.equal(install(clone).status, 0);
  const tree = join(root, "arbol");
  git(clone, "worktree", "add", "-q", "-b", "aparte", tree);
  assert.equal(existsSync(join(tree, "scripts")), false);
  commit(tree, "uno", { GIT_AUTHOR_EMAIL: WORK });
  assert.notEqual(push(tree, "origin", "aparte").status, 0);
});

test("borrar una rama se puede, y sin node la subida se corta", () => {
  const { target, clone } = pair("borrar");
  assert.equal(install(clone).status, 0);
  assert.equal(push(clone, "origin", "HEAD:vieja").status, 0);
  assert.equal(push(clone, "origin", ":vieja").status, 0);
  assert.equal(git(target, "branch", "--list", "vieja"), "");
  commit(clone, "uno");
  // Solo git y lo básico en el PATH.
  const bin = join(root, "sin-node");
  mkdirSync(bin, { recursive: true });
  for (const tool of ["git", "sh", "dirname"]) {
    const found = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    execFileSync("ln", ["-sf", found, join(bin, tool)]);
  }
  const pushed = spawnSync("git", ["push", "origin", "HEAD:otra"], {
    cwd: clone,
    env: { ...ENV, PATH: bin },
    encoding: "utf8",
  });
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /node/);
  assert.equal(git(target, "branch", "--list", "otra"), "");
});

test("no se instala si no va a correr, ni encima de otro gancho, ni con un correo prohibido", () => {
  const { clone } = pair("no-instala");
  const forbidden = install(clone, WORK, { MIXTO_BLOCKED_HASHES: sha256("empresa") });
  assert.equal(forbidden.status, 1);
  assert.doesNotMatch(forbidden.stderr, /empresa/);
  assert.equal(install(clone, "no-es-correo").status, 1);
  const hook = join(clone, ".git/hooks/pre-push");
  mkdirSync(join(clone, ".git/hooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  assert.match(install(clone).stderr, /Ya hay un gancho/);
  assert.equal(readFileSync(hook, "utf8"), "#!/bin/sh\nexit 0\n");
  rmSync(hook);
  git(clone, "config", "core.hooksPath", join(root, "compartidos"));
  assert.match(install(clone).stderr, /core\.hooksPath/);
  // Nada quedó a medias: el correo del clon sigue siendo el general.
  assert.equal(git(clone, "config", "user.email"), WORK);
});

test("el control mira los commits del tramo y dice el campo, no la palabra", () => {
  const { clone } = pair("control");
  const from = git(clone, "rev-parse", "HEAD");
  const list = { MIXTO_BLOCKED_HASHES: sha256("empresa") };
  const good = commit(clone, "bien", { GIT_AUTHOR_EMAIL: OWN, GIT_COMMITTER_EMAIL: OWN });
  const clean = run(clone, [CHECK, from, good], list);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /1 revisados/);
  const bad = commit(clone, "un mensaje de la empresa");
  const dirty = run(clone, [CHECK, from, bad], list);
  assert.equal(dirty.status, 1);
  for (const field of ["correo del autor", "correo de quien lo guardó", "mensaje"]) {
    assert.ok(dirty.stderr.includes(field), field);
  }
  assert.doesNotMatch(dirty.stderr, /empresa/);
  // En el registro de GitHub, que puede ser público, solo cuántos: con el campo se adivina la palabra.
  const inPublic = run(clone, [CHECK, from, bad], { ...list, GITHUB_ACTIONS: "true" });
  assert.equal(inPublic.status, 1);
  assert.match(inPublic.stderr, /Hay 1 commits/);
  assert.doesNotMatch(inPublic.stderr, new RegExp(`${bad.slice(0, 7)}|correo|autor|empresa`));
  // Lo que ya estaba antes del tramo no se vuelve a acusar.
  const next = commit(clone, "bien", { GIT_AUTHOR_EMAIL: OWN, GIT_COMMITTER_EMAIL: OWN });
  assert.equal(run(clone, [CHECK, bad, next], list).status, 0);
  // Sin punto de partida conocido se revisa todo.
  assert.equal(run(clone, [CHECK, "0".repeat(40), next], list).status, 1);
});

test("sin lista privada el control avisa, y falla donde es obligatoria", () => {
  const { clone } = pair("sin-lista");
  const head = git(clone, "rev-parse", "HEAD");
  const args = [CHECK, "0".repeat(40), head];
  const optional = run(clone, args, { MIXTO_BLOCKED_HASHES: "" });
  assert.equal(optional.status, 0);
  assert.match(optional.stderr, /Sin lista privada/);
  assert.equal(run(clone, args, { MIXTO_REQUIRE_BLOCKED_HASHES: "true" }).status, 1);
});

test("CI corre el control con la historia entera y la lista privada", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const job = ci.slice(ci.indexOf("\n  agnostic:"), ci.indexOf("\n  lint:"));
  assert.match(job, /fetch-depth: 0/);
  const step = job.slice(job.indexOf('node scripts/check-commits.mjs "$DESDE" "$HASTA"'));
  assert.match(step, /MIXTO_BLOCKED_HASHES: \$\{\{ secrets\.MIXTO_BLOCKED_HASHES \}\}/);
  assert.match(step, /MIXTO_REQUIRE_BLOCKED_HASHES: \$\{\{ github\.event_name == 'push'/);
});
