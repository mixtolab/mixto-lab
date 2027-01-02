// Looks for forbidden words in what a commit says outside its files: name and email of whoever
// wrote it and of whoever committed it, and its message (ADR 0277). `check-agnostic.mjs` looks at the files.
// And for what no commit should carry: a file that git ignores, such as the results of a test, with the folders of
// whoever ran it. Taking it out in a later commit does not take it out of the history that is published.
//
//   node scripts/check-commits.mjs <from> <to>
//
// It reviews the commits of `to` that `from` does not have. If `from` does not exist (the first push of a
// branch, or a rewritten history), it reviews the whole history of `to`: too much, never too little.
// With `MIXTO_MERGED_ON_GITHUB=true`, as on a push to main, it does not look at who merged with GitHub's
// button: there GitHub writes the account of whoever merges, whose name is already public (ADR 0321).
// The private list comes in the same way as in `check-agnostic.mjs` (ADR 0216 and 0260). No notice repeats the
// word. In GitHub Actions it says only how many commits: anyone reads a public repo's log,
// and with the commit and the field one can guess which word is on the list. The detail comes out when run
// on a team machine.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";
import { missingPrivateList, readPrivateHashes, sha256, words } from "./check-agnostic.mjs";

const FIELDS = ["author name", "author email", "committer name", "committer email", "message"];
const COMMITTER = FIELDS.indexOf("committer name");
const COMMITTER_EMAIL = FIELDS.indexOf("committer email");

/** The address GitHub gives to whoever keeps theirs private. An account that shows its own is looked at. */
const GITHUB_PRIVATE = /^(?:\d+\+)?[a-z\d-]+@users\.noreply\.github\.com$/i;

const rangeOf = (repo, from, to) => {
  const known = spawnSync("git", ["cat-file", "-e", `${from}^{commit}`], { cwd: repo });
  return known.status === 0 ? [to, "--not", from] : [to];
};

/** The files that some commit brings and git ignores with the rules of `repo`, also if a later one takes them out. */
export function ignoredFiles(repo, from, to) {
  const read = (args, input) =>
    spawnSync("git", args, { cwd: repo, encoding: "utf8", input, maxBuffer: 1024 * 1024 * 1024 });
  const log = read([
    ...["--no-replace-objects", "-c", "log.showSignature=false", "log", "-z", "--format="],
    ...["--name-only", "--no-renames", "--diff-filter=A", ...rangeOf(repo, from, to)],
  ]);
  if (log.status !== 0) throw new Error("git could not read the files of the commits");
  const files = [...new Set(log.stdout.split(/[\0\n]+/).filter(Boolean))];
  const ignored = read(["check-ignore", "--no-index", "--stdin", "-z"], files.join("\0"));
  // 1 is how it says that it ignores none.
  if (ignored.status !== 0 && ignored.status !== 1)
    throw new Error("git could not say which files it ignores");
  return ignored.stdout.split("\0").filter(Boolean);
}

export function checkCommits(repo, from, to, blockedHashes, { mergedOnGitHub = false } = {}) {
  const range = rangeOf(repo, from, to);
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
  // What git managed to say does not travel in the error: it carries names, emails and messages.
  if (log.status !== 0) throw new Error("git could not read the commits: nothing was reviewed");
  const out = log.stdout;
  const values = out === "" ? [] : out.split("\0");
  const size = FIELDS.length + 1;
  const blocked = new Set(blockedHashes);
  const problems = [];
  for (let i = 0; i + size <= values.length; i += size) {
    const commit = (values[i] ?? "").slice(0, 12);
    const button = mergedOnGitHub && GITHUB_PRIVATE.test(values[i + COMMITTER_EMAIL + 1] ?? "");
    FIELDS.forEach((field, n) => {
      if (button && (n === COMMITTER || n === COMMITTER_EMAIL)) return;
      const found = [...words(values[i + n + 1] ?? "")].some((word) => blocked.has(sha256(word)));
      if (found) problems.push(`commit ${commit}: ${field}`);
    });
  }
  return { commits: Math.floor(values.length / size), problems };
}

if (calledDirectly(import.meta.url)) {
  const [from, to] = process.argv.slice(2);
  if (!from || !to) {
    console.error("Usage: node scripts/check-commits.mjs <from> <to>");
    process.exit(2);
  }
  const here = fileURLToPath(new URL(".", import.meta.url));
  const config = JSON.parse(readFileSync(join(here, "agnostic.config.json"), "utf8"));
  const privateHashes = readPrivateHashes(here, process.env);
  const missing = missingPrivateList(privateHashes, process.env);
  if (missing) console.error(`Aviso: ${missing.message}`);
  let result = { commits: 0, problems: [] };
  let ignored = [];
  try {
    ignored = ignoredFiles(process.cwd(), from, to);
    result = checkCommits(process.cwd(), from, to, [...config.blockedHashes, ...privateHashes], {
      mergedOnGitHub: process.env.MIXTO_MERGED_ON_GITHUB === "true",
    });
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
        ? `There are ${total} commits with a forbidden word. Which ones: run this check on a machine that has the list.`
        : `Commits with a forbidden word:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
  }
  if (ignored.length > 0) {
    console.error(
      `Files that git ignores and a commit brings. Take them out of that commit: a later one leaves them in the history.\n${ignored.map((file) => `  - ${file}`).join("\n")}`,
    );
  }
  if (problems.length > 0 || ignored.length > 0 || missing?.fail) process.exit(1);
  console.log(`Commits: ${commits} reviewed, no problems.`);
}
