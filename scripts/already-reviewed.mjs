// Did a pull request already pass every check with exactly this code? (ADR 0310)
//
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/name node scripts/already-reviewed.mjs
//
// It writes a single line on standard output: `yes` or `no`. On a push to main, `yes` spares the
// checks that would say the same again. The reasons go to standard error.
//
// What is compared is the content, not the commit: the name of the git tree, which is a hash of every
// file. The job `tested` of ci.yml, which only runs when all the others are green, leaves an artifact
// with that name. So it holds whichever way the pull request came in, and as soon as main carries one
// more line than what was tested, the name is another one and everything runs.
//
// When in doubt the answer is `no`: no proof, a proof whose run did not end green, an answer from
// GitHub that is not understood or no answer at all.
import { execFileSync } from "node:child_process";
import { calledDirectly } from "../deploy/direct-call.mjs";

const WORKFLOW = ".github/workflows/ci.yml";
const DEADLINE_MS = 15_000;

/** The name of the artifact that says this tree passed. The same one that `tested` writes. */
export const proofOf = (tree) => `tested-${tree}`;

/**
 * The run that proves it, or null. `get` receives a path of GitHub's API and returns its JSON.
 */
export async function provenBy(tree, repo, get) {
  if (!/^[0-9a-f]{40,64}$/.test(tree)) return null;
  const { artifacts } = await get(
    `/repos/${repo}/actions/artifacts?per_page=20&name=${proofOf(tree)}`,
  );
  for (const artifact of artifacts) {
    // The filter by name is GitHub's: it is looked at again here.
    if (artifact.name !== proofOf(tree) || !artifact.workflow_run) continue;
    const run = await get(`/repos/${repo}/actions/runs/${artifact.workflow_run.id}`);
    const green = run.status === "completed" && run.conclusion === "success";
    if (green && run.event === "pull_request" && run.path === WORKFLOW) return run.html_url;
  }
  return null;
}

async function fromGitHub(path) {
  const answer = await fetch(`${process.env.GITHUB_API_URL ?? "https://api.github.com"}${path}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
    },
    signal: AbortSignal.timeout(DEADLINE_MS),
  });
  if (!answer.ok) throw new Error(`GitHub answered ${answer.status} to ${path}`);
  return answer.json();
}

if (calledDirectly(import.meta.url)) {
  let run = null;
  try {
    const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
    run = await provenBy(tree, process.env.GITHUB_REPOSITORY, fromGitHub);
    console.error(run ? `This code already passed: ${run}` : "No green run with this code.");
  } catch (error) {
    console.error(`It could not be known: ${error.message}`);
  }
  console.log(run ? "yes" : "no");
}
