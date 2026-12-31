// Did a run already pass every check with exactly this code? (ADR 0310 and 0356)
//
//   GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/name node scripts/already-reviewed.mjs
//
// It writes a single line on standard output: `yes` or `no`. In the merge queue and on a push to
// main, `yes` spares the checks that would say the same again. The reasons go to standard error.
//
// What is compared is the content, not the commit: the name of the git tree, which is a hash of every
// file. The job `tested` of ci.yml, which only runs when all the others are green, leaves an artifact
// with that name. So it holds whichever way the pull request came in, and as soon as main carries one
// more line than what was tested, the name is another one and everything runs.
//
// The proof counts only from a run of a branch of this repository. A pull request from a fork runs its
// own copy of ci.yml, which can leave a proof with any name, and in the queue that proof would spare
// the only run that looks at another pull request on today's main.
//
// On a push to main it waits for the run of the queue on that same commit: the queue enters it as soon
// as the required checks are green, and the proof is left right after.
//
// When in doubt the answer is `no`: no proof, a proof whose run did not end green, an answer from
// GitHub that is not understood or no answer at all.
import { execFileSync } from "node:child_process";
import { calledDirectly } from "../deploy/direct-call.mjs";

const WORKFLOW = ".github/workflows/ci.yml";
const PROVING = ["pull_request", "merge_group"];
const DEADLINE_MS = 15_000;
/** 3 minutes in all: the job that asks has 5. */
const QUEUE_PAUSE_MS = 10_000;
const QUEUE_TRIES = 18;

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
    const ours = run.head_repository?.full_name === repo;
    if (green && ours && PROVING.includes(run.event) && run.path === WORKFLOW) return run.html_url;
  }
  return null;
}

/** Whether the queue's run of this commit is still going, and so may still leave its proof. */
async function queueStillRunning(sha, repo, get) {
  if (!/^[0-9a-f]{40,64}$/.test(sha ?? "")) return false;
  const { workflow_runs: runs } = await get(
    `/repos/${repo}/actions/runs?event=merge_group&head_sha=${sha}&per_page=20`,
  );
  return runs.some((run) => run.path === WORKFLOW && run.status !== "completed");
}

/**
 * Like `provenBy`, but on a push to main it asks again while the queue's run of that commit has not
 * ended.
 */
export async function provenOnce(
  { tree, repo, event, sha },
  get,
  pause = () => new Promise((resolve) => setTimeout(resolve, QUEUE_PAUSE_MS)),
) {
  for (let tries = 0; ; tries += 1) {
    // Asked before looking for the proof: a run that ends between the two is still seen.
    const waiting =
      event === "push" && tries < QUEUE_TRIES && (await queueStillRunning(sha, repo, get));
    const run = await provenBy(tree, repo, get);
    if (run || !waiting) return run;
    await pause();
  }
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
    const { GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event, GITHUB_SHA: sha } = process.env;
    run = await provenOnce({ tree, repo, event, sha }, fromGitHub);
    console.error(run ? `This code already passed: ${run}` : "No green run with this code.");
  } catch (error) {
    console.error(`It could not be known: ${error.message}`);
  }
  console.log(run ? "yes" : "no");
}
