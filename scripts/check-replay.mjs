// Says, before the merge queue does, if a pull request can enter main. The queue applies its commits one by
// one and leaves out the merges, and with them the conflicts they solved (ADR 0356): a branch whose final
// result does not conflict may still be refused.
//
//   node scripts/check-replay.mjs <base> <head>
//
// It applies them the same way, without touching any branch or file. Exits with 1 if one conflicts or if there are
// more than GitHub applies, and with 2 if it could not be checked.
import { spawnSync } from "node:child_process";
import { calledDirectly } from "../deploy/direct-call.mjs";

/**
 * How many commits GitHub applies one by one in a pull request. With more it says that it has no conflicts, and it
 * does not enter.
 * https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits
 */
export const MOST_COMMITS = 100;

/** What git answers, or an error if it ended in a way that `expected` does not have. */
function git(repo, args, expected = [0]) {
  const { status, stdout, stderr } = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (!expected.includes(status)) throw new Error(`git ${args[0]}: ${stderr || "did not run"}`);
  return { status, lines: stdout.split("\n").filter(Boolean) };
}

/** How many commits `head` has that `base` does not, as GitHub counts those of a pull request. */
export const commitsOf = (repo, base, head) =>
  Number(git(repo, ["rev-list", "--count", head, "--not", base]).lines[0]);

/** The first commit of `head` that conflicts when applied on `base`, or null if all of them enter. */
export function firstConflict(repo, base, head) {
  const commits = git(repo, [
    "rev-list",
    "--reverse",
    "--topo-order",
    "--no-merges",
    head,
    "--not",
    base,
  ]).lines;
  let tree = git(repo, ["rev-parse", `${base}^{tree}`]).lines[0];
  for (const commit of commits) {
    const { status, lines } = git(
      repo,
      [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        `--merge-base=${commit}^`,
        tree,
        commit,
      ],
      [0, 1],
    );
    if (status === 1) return { commit, files: lines.slice(1) };
    tree = lines[0];
  }
  return null;
}

if (calledDirectly(import.meta.url)) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) {
    console.error("Usage: node scripts/check-replay.mjs <base> <head>");
    process.exit(2);
  }
  let found;
  let commits;
  try {
    commits = commitsOf(process.cwd(), base, head);
    found = firstConflict(process.cwd(), base, head);
  } catch (error) {
    console.error(`It could not be checked. ${error.message}`);
    process.exit(2);
  }
  if (commits > MOST_COMMITS) {
    console.error(
      `The merge queue would refuse this branch: it has ${commits} commits, and GitHub applies up to ${MOST_COMMITS}. Join the ones that go together, or send it in several pull requests.`,
    );
  }
  if (found) {
    console.error(
      `The merge queue would refuse this branch: it applies the commits one by one, without the merges, and ${found.commit.slice(0, 12)} conflicts in:\n` +
        `${found.files.map((file) => `  - ${file}`).join("\n")}\n` +
        "Start a new branch from main and bring your commits with git cherry-pick: CONTRIBUTING.md, «How a pull request enters main».",
    );
  }
  if (found || commits > MOST_COMMITS) process.exit(1);
  console.log("The commits enter one by one, as the merge queue applies them.");
}
