import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { proofOf, provenBy, provenOnce } from "./already-reviewed.mjs";

const SCRIPT = fileURLToPath(new URL("./already-reviewed.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TREE = "a".repeat(40);

const GREEN = {
  status: "completed",
  conclusion: "success",
  event: "pull_request",
  path: ".github/workflows/ci.yml",
  head_repository: { full_name: "o/r" },
  html_url: "https://example.com/runs/7",
};

/** GitHub with these proofs and these runs. */
const github = (artifacts, runs) => async (path) =>
  path.includes("/actions/artifacts?") ? { artifacts } : runs[path.split("/").at(-1)];

const proof = (id, tree = TREE) => ({ name: proofOf(tree), workflow_run: { id } });

describe("a push to main whose code already passed", () => {
  it("is recognized by the green run that left its tree", async () => {
    assert.equal(await provenBy(TREE, "o/r", github([proof(7)], { 7: GREEN })), GREEN.html_url);
  });

  it("asks only for this tree", async () => {
    const asked = [];
    await provenBy(TREE, "o/r", async (path) => {
      asked.push(path);
      return { artifacts: [] };
    });
    assert.deepEqual(asked, [`/repos/o/r/actions/artifacts?per_page=20&name=tested-${TREE}`]);
  });

  it("does not pass with another tree, even if GitHub returned it", async () => {
    const other = proof(7, "b".repeat(40));
    assert.equal(await provenBy(TREE, "o/r", github([other], { 7: GREEN })), null);
  });

  it("does not pass without a proof, or with something that is not a tree", async () => {
    assert.equal(await provenBy(TREE, "o/r", github([], {})), null);
    assert.equal(await provenBy("", "o/r", github([proof(7, "")], { 7: GREEN })), null);
  });

  for (const [what, change] of Object.entries({
    "is still running": { status: "in_progress", conclusion: null },
    "ended red": { conclusion: "failure" },
    "was cancelled": { conclusion: "cancelled" },
    "was not of a pull request": { event: "push" },
    "was of another workflow": { path: ".github/workflows/desktop.yml" },
    "was of a pull request from a fork": { head_repository: { full_name: "someone/r" } },
    "does not say where it came from": { head_repository: null },
  })) {
    it(`does not pass if the run ${what}`, async () => {
      const get = github([proof(7)], { 7: { ...GREEN, ...change } });
      assert.equal(await provenBy(TREE, "o/r", get), null);
    });
  }

  it("is recognized by the green run of the merge queue too", async () => {
    const queued = { ...GREEN, event: "merge_group" };
    assert.equal(await provenBy(TREE, "o/r", github([proof(7)], { 7: queued })), GREEN.html_url);
  });

  it("a run that does not count does not hide one that does", async () => {
    const runs = { 6: { ...GREEN, conclusion: "failure" }, 7: GREEN };
    assert.equal(await provenBy(TREE, "o/r", github([proof(6), proof(7)], runs)), GREEN.html_url);
  });
});

describe("a push to main right behind the merge queue", () => {
  const SHA = "c".repeat(40);
  const push = { tree: TREE, repo: "o/r", event: "push", sha: SHA };

  /** GitHub where the queue's run of the commit ends, green, after `busy` questions about it. */
  function queue(busy) {
    const asked = { runs: 0, pauses: 0 };
    const ended = () => asked.runs > busy;
    const get = async (path) => {
      if (path.includes("/actions/runs?")) {
        assert.equal(path, `/repos/o/r/actions/runs?event=merge_group&head_sha=${SHA}&per_page=20`);
        asked.runs += 1;
        const status = ended() ? "completed" : "in_progress";
        return { workflow_runs: [{ path: GREEN.path, status }] };
      }
      if (path.includes("/actions/artifacts?")) return { artifacts: ended() ? [proof(7)] : [] };
      return { ...GREEN, event: "merge_group" };
    };
    const pause = async () => {
      asked.pauses += 1;
    };
    return { get, pause, asked };
  }

  it("waits for the queue's run to end and leave its proof", async () => {
    const { get, pause, asked } = queue(2);
    assert.equal(await provenOnce(push, get, pause), GREEN.html_url);
    assert.equal(asked.pauses, 2);
  });

  it("gives up after a while, and everything runs", async () => {
    const { get, pause, asked } = queue(Number.POSITIVE_INFINITY);
    assert.equal(await provenOnce(push, get, pause), null);
    assert.equal(asked.pauses, 18);
  });

  it("does not wait without a run of the queue, nor inside the queue, which would be for itself", async () => {
    const none = async (path) =>
      path.includes("/actions/runs?") ? { workflow_runs: [] } : { artifacts: [] };
    const never = async () => assert.fail("it waited");
    assert.equal(await provenOnce(push, none, never), null);
    const { get, asked } = queue(Number.POSITIVE_INFINITY);
    assert.equal(await provenOnce({ ...push, event: "merge_group" }, get, never), null);
    assert.equal(asked.runs, 0);
  });
});

describe("the command", () => {
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: ROOT, encoding: "utf8" });

  /** What it says with a GitHub that answers this. */
  async function ask(answer) {
    const server = createServer((req, res) => {
      const { status = 200, body } = answer(req);
      res.writeHead(status, { "content-type": "application/json" }).end(body);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const child = spawn(process.execPath, [SCRIPT], {
        cwd: ROOT,
        env: {
          PATH: process.env.PATH,
          GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
          GITHUB_REPOSITORY: "o/r",
          GITHUB_TOKEN: "t",
        },
      });
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
      });
      const status = await new Promise((resolve) => child.on("close", resolve));
      return { status, out };
    } finally {
      server.close();
    }
  }

  it("says yes with the tree of the commit it is on", async () => {
    const { status, out } = await ask((req) => {
      assert.equal(req.headers.authorization, "Bearer t");
      return req.url.includes("/actions/artifacts?")
        ? { body: JSON.stringify({ artifacts: [proof(7, tree.trim())] }) }
        : { body: JSON.stringify(GREEN) };
    });
    assert.deepEqual({ status, out }, { status: 0, out: "yes\n" });
  });

  it("says no when GitHub refuses, or answers something else", async () => {
    for (const answer of [{ status: 403, body: "{}" }, { body: "{}" }, { body: "<html>" }]) {
      assert.deepEqual(await ask(() => answer), { status: 0, out: "no\n" });
    }
  });

  it("says no when there is nobody at the other end", () => {
    const { status, stdout } = spawnSync(process.execPath, [SCRIPT], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        GITHUB_API_URL: "http://127.0.0.1:1",
        GITHUB_REPOSITORY: "o/r",
      },
    });
    assert.deepEqual({ status, stdout }, { status: 0, stdout: "no\n" });
  });
});
