// The check that applies the commits of a pull request as the merge queue does. Each test uses real git.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CHECK = fileURLToPath(new URL("./check-replay.mjs", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "replay-")));
after(() => rmSync(root, { recursive: true, force: true }));

// Nothing from where it runs: neither its account nor its hooks.
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
};
writeFileSync(
  ENV.GIT_CONFIG_GLOBAL,
  "[user]\n\tname = Ana\n\temail = ana@users.noreply.github.com\n[init]\n\tdefaultBranch = main\n",
);

/** A repository with one file on main, and a branch that leaves from there. */
function repository(name) {
  const repo = join(root, name);
  execFileSync("git", ["init", "-q", repo], { env: ENV });
  const git = (...args) =>
    execFileSync("git", args, { cwd: repo, env: ENV, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file, text) => {
    writeFileSync(join(repo, file), text);
    git("add", file);
    git("commit", "-q", "-m", `${file}: ${text}`);
    return git("rev-parse", "HEAD");
  };
  write("goal", "first");
  git("branch", "work");
  const check = (base = "main", head = "work") =>
    spawnSync(process.execPath, [CHECK, base, head], { cwd: repo, env: ENV, encoding: "utf8" });
  return { repo, git, write, check };
}

/** Both sides change the same file, and the branch brings main in to solve it. */
function solvedInAMerge(name) {
  const all = repository(name);
  all.write("goal", "of main");
  all.git("switch", "-q", "work");
  const refused = all.write("goal", "of the branch");
  assert.throws(() => all.git("merge", "-q", "main"));
  writeFileSync(join(all.repo, "goal"), "of both");
  all.git("commit", "-qam", "Bring in main");
  return { ...all, refused };
}

test("a branch that solved its conflict in a merge is refused, though its result does not conflict", () => {
  const { git, check, refused } = solvedInAMerge("merged");
  // What GitHub looks at to say that it can be merged: the final result.
  git("merge-tree", "--write-tree", "main", "work");
  const { status, stderr } = check();
  assert.equal(status, 1);
  assert.match(stderr, new RegExp(`${refused.slice(0, 12)} conflicts in:\n {2}- goal\n`));
});

test("the same work brought on main enters", () => {
  const { git, check } = solvedInAMerge("again");
  git("switch", "-q", "-c", "clean", "main");
  git("checkout", "work", "--", "goal");
  git("commit", "-qm", "Of both");
  assert.equal(check("main", "clean").status, 0);
});

test("a merge that solved nothing does not get in the way", () => {
  const { git, write, check } = repository("quiet");
  write("other", "of main");
  git("switch", "-q", "work");
  write("goal", "of the branch");
  git("merge", "-q", "--no-edit", "main");
  write("goal", "of the branch, later");
  assert.equal(check().status, 0);
});

test("a branch without commits of its own enters, and looking changes nothing", () => {
  const { git, write, check } = repository("empty");
  write("goal", "of main");
  const before = git("for-each-ref") + git("status", "--porcelain");
  assert.equal(check().status, 0);
  assert.equal(git("for-each-ref") + git("status", "--porcelain"), before);
});

test("a branch with more commits than GitHub applies is refused, and one with as many enters", () => {
  const { git, check } = repository("many");
  git("switch", "-q", "work");
  // Made from one list: a hundred commits, one by one, take their time.
  const many = (count) =>
    Array.from(
      { length: count },
      (_, n) =>
        `commit refs/heads/work\ncommitter Ana <ana@users.noreply.github.com> ${n + 1} +0000\ndata 1\nx\n${n === 0 ? "from refs/heads/main^0\n" : ""}M 100644 inline step\ndata <<END\n${n}\nEND\n\n`,
    ).join("");
  const bring = (count) =>
    execFileSync("git", ["fast-import", "--quiet", "--force"], {
      cwd: git("rev-parse", "--show-toplevel"),
      env: ENV,
      input: many(count),
    });
  bring(100);
  assert.equal(check().status, 0);
  bring(101);
  const { status, stderr } = check();
  assert.equal(status, 1);
  assert.match(stderr, /it has 101 commits, and GitHub applies up to 100/);
});

test("what could not be looked at is not taken as good", () => {
  const { check } = repository("missing");
  assert.equal(check("nowhere").status, 2);
});
