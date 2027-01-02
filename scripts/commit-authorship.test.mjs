// The guard that does not let an email that does not belong be pushed, and the check that looks at the commits (ADR 0277).
// Each test uses real git: a clone, a target and a `git push`.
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

const INSTALL = fileURLToPath(new URL("./install-authorship-guard.mjs", import.meta.url));
const CHECK = fileURLToPath(new URL("./check-commits.mjs", import.meta.url));
const OWN = "ana@users.noreply.github.com";
const WORK = "ana@company.com";
const root = realpathSync(mkdtempSync(join(tmpdir(), "authorship-")));
after(() => rmSync(root, { recursive: true, force: true }));

// With nothing from where it runs: neither its email, nor its list, nor its hooks, nor whether it is GitHub (there the check
// says less, and the test that looks at it sets it itself).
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

/** A target with a commit and its clone. */
function pair(name) {
  const target = join(root, `${name}.git`);
  const clone = join(root, name);
  git(root, "init", "-q", "--bare", target);
  git(root, "clone", "-q", target, clone);
  commit(clone, "first", { GIT_AUTHOR_EMAIL: OWN, GIT_COMMITTER_EMAIL: OWN });
  git(clone, "push", "-q", "origin", "HEAD:main");
  git(clone, "fetch", "-q");
  return { target, clone };
}

test("installed, the clone records with its email and pushes; the global configuration does not change", () => {
  const { target, clone } = pair("normal");
  const before = readFileSync(globalConfig, "utf8");
  const done = install(clone);
  assert.equal(done.status, 0, done.stderr);
  const last = commit(clone, "second");
  assert.equal(git(clone, "log", "-1", "--format=%ae %ce"), `${OWN} ${OWN}`);
  const pushed = push(clone, "origin", "HEAD:main");
  assert.equal(pushed.status, 0, pushed.stderr);
  assert.equal(git(target, "rev-parse", "main"), last);
  assert.equal(readFileSync(globalConfig, "utf8"), before);
  // Without the private list it could not check the chosen email, and it says so.
  assert.match(done.stderr, /without the private list/);
  const checked = install(clone, OWN, { MIXTO_BLOCKED_HASHES: sha256("company") });
  assert.equal(checked.stderr, "");
});

const CASES = [
  ["author", { GIT_AUTHOR_EMAIL: WORK }, "one", /author/],
  ["committer", { GIT_COMMITTER_EMAIL: WORK }, "one", /committer/],
  ["message", {}, `one\n\nCo-authored-by: Ana <${WORK}>`, /message/],
  ["empty email", { GIT_AUTHOR_EMAIL: "" }, "one", /author/],
  ["email set as name", { GIT_AUTHOR_NAME: WORK }, "one", /author/],
  ["accent before the at sign", {}, "one\n\nCo-authored-by: José <josé@company.com>", /message/],
];
for (const [name, env, message, expected] of CASES) {
  test(`cuts the push because of: ${name}, without repeating the email`, () => {
    const { target, clone } = pair(`cut-${name.replaceAll(" ", "-")}`);
    assert.equal(install(clone).status, 0);
    const before = git(target, "rev-parse", "main");
    commit(clone, message, env);
    // Even if the last commit is fine, the previous one would be pushed too.
    commit(clone, "another");
    const pushed = push(clone, "origin", "HEAD:main");
    assert.notEqual(pushed.status, 0);
    assert.match(pushed.stderr, expected);
    assert.doesNotMatch(pushed.stderr, /company/);
    assert.equal(git(target, "rev-parse", "main"), before);
  });
}

test("an annotated tag with another email is not pushed", () => {
  const { target, clone } = pair("tag");
  assert.equal(install(clone).status, 0);
  execFileSync("git", ["tag", "-a", "v1", "-m", "one"], {
    cwd: clone,
    env: { ...ENV, GIT_COMMITTER_EMAIL: WORK },
  });
  const pushed = push(clone, "origin", "v1");
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /tag .*tagger/);
  assert.equal(git(target, "tag"), "");
});

test("what the target already has does not stop it; what only another target has does", () => {
  const { target, clone } = pair("two-targets");
  // Another person pushed with their email: it is already out.
  const other = join(root, "other-person");
  git(root, "clone", "-q", target, other);
  commit(other, "from outside");
  git(other, "push", "-q", "origin", "HEAD:main");
  assert.equal(install(clone).status, 0);
  git(clone, "pull", "-q", "origin", "main");
  commit(clone, "on top");
  const pushed = push(clone, "origin", "HEAD:main");
  assert.equal(pushed.status, 0, pushed.stderr);
  // The same clone, towards a new target that has nothing: there that commit would go out.
  const second = join(root, "second-target.git");
  git(root, "init", "-q", "--bare", second);
  git(clone, "remote", "add", "nuevo", second);
  assert.notEqual(push(clone, "nuevo", "HEAD:main").status, 0);
  assert.notEqual(push(clone, second, "HEAD:main").status, 0);
});

/**
 * A private repo with history made with the work email, its clone, which knows it as `origin`,
 * and a public repo that only has a clean commit.
 */
function privateAndPublic(name) {
  const { target, clone } = pair(`${name}-privado`);
  commit(clone, "from before the guard");
  git(clone, "push", "-q", "origin", "HEAD:main", "HEAD:tarea-vieja");
  git(clone, "fetch", "-q");
  const { target: published } = pair(`${name}-publico`);
  return { target, clone, published };
}
const SAME_NAME = [
  ["changes address", (clone, _, to) => git(clone, "remote", "set-url", "origin", to)],
  [
    "changes address and fetches what is new",
    (clone, _, to) => {
      git(clone, "remote", "set-url", "origin", to);
      git(clone, "fetch", "-q", "origin");
    },
  ],
  [
    "fetches from one repo and pushes to another",
    (clone, _, to) => git(clone, "remote", "set-url", "--push", "origin", to),
  ],
  [
    "git changes the address on pushing",
    (clone, from, to) => git(clone, "config", `url.${to}.pushInsteadOf`, from),
  ],
  [
    "git would change the address on asking it",
    (clone, from, to) => {
      git(clone, "remote", "set-url", "origin", "atajo:repo");
      git(clone, "config", `url.${to}.pushInsteadOf`, "atajo:repo");
      git(clone, "config", `url.${from}.insteadOf`, to);
    },
  ],
  [
    "has as address the name of another",
    (clone, from, to) => {
      symlinkSync(to, join(clone, "mirror"));
      git(clone, "remote", "set-url", "origin", "mirror");
      git(clone, "remote", "add", "mirror", from);
    },
  ],
];
for (const [name, change] of SAME_NAME) {
  test(`what the target has is asked to the target: the same name ${name}`, () => {
    const { target, clone, published } = privateAndPublic(name.replaceAll(" ", "-"));
    change(clone, target, published);
    assert.equal(install(clone).status, 0);
    commit(clone, "new, with the clone's email");
    const pushed = push(clone, "origin", "HEAD:branch");
    assert.notEqual(pushed.status, 0);
    assert.match(pushed.stderr, /Nothing was pushed/);
    assert.doesNotMatch(git(published, "log", "--all", "--format=%ae"), /company/);
  });
}

test("if git fails half way, no notice repeats an email", () => {
  const { target, clone } = pair("falla-a-medias");
  assert.equal(install(clone).status, 0);
  const from = git(clone, "rev-parse", "HEAD");
  const lost = commit(clone, "uno", { GIT_AUTHOR_EMAIL: WORK });
  const last = commit(clone, "dos", { GIT_AUTHOR_EMAIL: WORK });
  rmSync(join(clone, ".git/objects", lost.slice(0, 2), lost.slice(2)));
  const pushed = push(clone, "origin", "HEAD:branch");
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /could not be checked/);
  assert.equal(git(target, "branch", "--list", "rama"), "");
  const checked = run(clone, [CHECK, from, last], { MIXTO_BLOCKED_HASHES: sha256("company") });
  assert.equal(checked.status, 1);
  for (const { stdout, stderr } of [pushed, checked])
    assert.doesNotMatch(stdout + stderr, /company/);
});

test("it guards from a branch that does not carry the script and from another tree of the same clone", () => {
  const { clone } = pair("otro-arbol");
  assert.equal(install(clone).status, 0);
  const tree = join(root, "arbol");
  git(clone, "worktree", "add", "-q", "-b", "aparte", tree);
  assert.equal(existsSync(join(tree, "scripts")), false);
  commit(tree, "uno", { GIT_AUTHOR_EMAIL: WORK });
  assert.notEqual(push(tree, "origin", "aparte").status, 0);
});

test("a branch can be deleted, and without node the push is cut", () => {
  const { target, clone } = pair("borrar");
  assert.equal(install(clone).status, 0);
  assert.equal(push(clone, "origin", "HEAD:vieja").status, 0);
  assert.equal(push(clone, "origin", ":vieja").status, 0);
  assert.equal(git(target, "branch", "--list", "vieja"), "");
  commit(clone, "uno");
  // Only git and the basics on the PATH.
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

test("it is not installed if it is not going to run, nor over another hook, nor with a forbidden email", () => {
  const { clone } = pair("no-instala");
  const forbidden = install(clone, WORK, { MIXTO_BLOCKED_HASHES: sha256("company") });
  assert.equal(forbidden.status, 1);
  assert.doesNotMatch(forbidden.stderr, /company/);
  assert.equal(install(clone, "no-es-correo").status, 1);
  const hook = join(clone, ".git/hooks/pre-push");
  mkdirSync(join(clone, ".git/hooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  assert.match(install(clone).stderr, /There is already a pre-push hook/);
  assert.equal(readFileSync(hook, "utf8"), "#!/bin/sh\nexit 0\n");
  rmSync(hook);
  git(clone, "config", "core.hooksPath", join(root, "compartidos"));
  assert.match(install(clone).stderr, /core\.hooksPath/);
  // Nothing was left half done: the clone's email is still the global one.
  assert.equal(git(clone, "config", "user.email"), WORK);
});

test("the check looks at the commits of the range and says the field, not the word", () => {
  const { clone } = pair("control");
  const from = git(clone, "rev-parse", "HEAD");
  const list = { MIXTO_BLOCKED_HASHES: sha256("company") };
  const good = commit(clone, "good", { GIT_AUTHOR_EMAIL: OWN, GIT_COMMITTER_EMAIL: OWN });
  const clean = run(clone, [CHECK, from, good], list);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /1 reviewed/);
  const bad = commit(clone, "a message from the company");
  const dirty = run(clone, [CHECK, from, bad], list);
  assert.equal(dirty.status, 1);
  for (const field of ["author email", "committer email", "message"]) {
    assert.ok(dirty.stderr.includes(field), field);
  }
  assert.doesNotMatch(dirty.stderr, /company/);
  // In GitHub's log, which may be public, only how many: with the field one can guess the word.
  const inPublic = run(clone, [CHECK, from, bad], { ...list, GITHUB_ACTIONS: "true" });
  assert.equal(inPublic.status, 1);
  assert.match(inPublic.stderr, /There are 1 commits/);
  assert.doesNotMatch(inPublic.stderr, new RegExp(`${bad.slice(0, 7)}|email|author|company`));
  // What was already there before the range is not accused again.
  const next = commit(clone, "good", { GIT_AUTHOR_EMAIL: OWN, GIT_COMMITTER_EMAIL: OWN });
  assert.equal(run(clone, [CHECK, bad, next], list).status, 0);
  // With no known starting point everything is reviewed.
  assert.equal(run(clone, [CHECK, "0".repeat(40), next], list).status, 1);
});

test("a file that git ignores is not carried by any commit, even if a later one takes it out", () => {
  const { clone } = pair("ignored");
  const from = git(clone, "rev-parse", "HEAD");
  const write = (file, text) => {
    mkdirSync(join(clone, file, ".."), { recursive: true });
    writeFileSync(join(clone, file), text);
    git(clone, "add", "-f", file);
  };
  write(".gitignore", "results/\n");
  write("año/kept.txt", "kept");
  const good = commit(clone, "what is kept");
  assert.equal(run(clone, [CHECK, from, good]).status, 0);
  write("año/results/output.json", "/home/ana/project");
  commit(clone, "with the results of a test");
  git(clone, "rm", "-q", "--cached", "año/results/output.json");
  const taken = commit(clone, "without them");
  const { status, stderr } = run(clone, [CHECK, from, taken]);
  assert.equal(status, 1);
  assert.match(stderr, /año\/results\/output\.json/);
  assert.doesNotMatch(stderr, /kept\.txt/);
});

test("who merges with GitHub's button is not looked at in main, and everything else still is", () => {
  const { clone } = pair("merge-button");
  const list = { MIXTO_BLOCKED_HASHES: ["company", "ana"].map(sha256).join(",") };
  const inMain = { ...list, MIXTO_MERGED_ON_GITHUB: "true" };
  const clean = { GIT_AUTHOR_NAME: "Team", GIT_AUTHOR_EMAIL: "team@example.com" };
  // As the button leaves them: the author stays, and who saved it is the account of whoever merges.
  const button = { ...clean, GIT_COMMITTER_NAME: "Ana", GIT_COMMITTER_EMAIL: `123+${OWN}` };
  const status = (message, env, where) => {
    const from = git(clone, "rev-parse", "HEAD");
    return run(clone, [CHECK, from, commit(clone, message, env)], where).status;
  };
  assert.equal(status("one", button, inMain), 0);
  // In the PR nobody has merged yet: whoever saved the commit is looked at.
  assert.equal(status("one", button, list), 1);
  assert.equal(status("one", button, { ...list, MIXTO_MERGED_ON_GITHUB: "false" }), 1);
  // In main, the address of a company, the author and the message are looked at as always.
  assert.equal(status("one", { ...button, GIT_COMMITTER_EMAIL: WORK }, inMain), 1);
  assert.equal(status("one", { ...button, GIT_COMMITTER_EMAIL: `${WORK}.${OWN}` }, inMain), 1);
  assert.equal(status("one", { ...button, GIT_AUTHOR_NAME: "Ana" }, inMain), 1);
  assert.equal(status("from the company", button, inMain), 1);
});

test("without a private list the check warns, and fails where it is mandatory", () => {
  const { clone } = pair("no-list");
  const head = git(clone, "rev-parse", "HEAD");
  const args = [CHECK, "0".repeat(40), head];
  const optional = run(clone, args, { MIXTO_BLOCKED_HASHES: "" });
  assert.equal(optional.status, 0);
  assert.match(optional.stderr, /No private list/);
  assert.equal(run(clone, args, { MIXTO_REQUIRE_BLOCKED_HASHES: "true" }).status, 1);
});

test("CI runs the check with the whole history and the private list", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const job = ci.slice(ci.indexOf("\n  agnostic:"), ci.indexOf("\n  lint:"));
  assert.match(job, /fetch-depth: 0/);
  const step = job.slice(job.indexOf('node scripts/check-commits.mjs "$DESDE" "$HASTA"'));
  assert.match(step, /MIXTO_BLOCKED_HASHES: \$\{\{ secrets\.MIXTO_BLOCKED_HASHES \}\}/);
  assert.match(step, /MIXTO_REQUIRE_BLOCKED_HASHES: \$\{\{ github\.event_name == 'push'/);
  assert.match(step, /MIXTO_MERGED_ON_GITHUB: \$\{\{ github\.event_name != 'pull_request' \}\}/);
});
