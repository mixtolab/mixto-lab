import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { callTick, readSchedulerConfig, runScheduler } from "./scheduler.mjs";

const SECRET = "made-up-scheduler-secret-for-tests";

/** A test entry point that notes down each call and answers like the app. */
async function startFakeApp(respond = (_req, res) => res.end(JSON.stringify({ started: 1 }))) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    respond(req, res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/api/internal/tick`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe("scheduler configuration", () => {
  it("names each variable with a problem", () => {
    const read = readSchedulerConfig({ TICK_INTERVAL_SECONDS: "2" });
    assert.equal(read.ok, false);
    assert.deepEqual(
      read.problems.map((p) => p.variable),
      ["TICK_URL", "TICK_SECRET", "TICK_INTERVAL_SECONDS"],
    );
  });

  it("rejects an address that is neither http nor https, or that carries a user", () => {
    for (const url of ["ftp://x.test/tick", "not an address", "https://u:p@x.test/tick"]) {
      const read = readSchedulerConfig({ TICK_URL: url, TICK_SECRET: SECRET });
      assert.equal(read.ok, false, url);
      assert.equal(read.problems[0].variable, "TICK_URL");
    }
  });

  it("takes the default values and does not repeat the secret in the problems", () => {
    const read = readSchedulerConfig({ TICK_URL: "https://x.test/tick", TICK_SECRET: SECRET });
    assert.deepEqual(read, {
      ok: true,
      config: {
        url: "https://x.test/tick",
        secret: SECRET,
        intervalSeconds: 20,
        timeoutSeconds: 330,
      },
    });
    const short = readSchedulerConfig({ TICK_URL: "https://x.test/tick", TICK_SECRET: "short" });
    assert.equal(short.ok, false);
    assert.ok(!JSON.stringify(short.problems).includes("short"));
  });
});

describe("call to the entry point", () => {
  it("calls with POST and the secret, and hands over what the app answers", async () => {
    const app = await startFakeApp();
    try {
      const outcome = await callTick({ url: app.url, secret: SECRET, timeoutSeconds: 5 });
      assert.deepEqual(outcome, { ok: true, status: 200, result: { started: 1 } });
      assert.deepEqual(app.calls, [
        { method: "POST", url: "/api/internal/tick", authorization: `Bearer ${SECRET}` },
      ]);
    } finally {
      await app.close();
    }
  });

  it("a 401 or an app that is down do not throw: they stay as a failure", async () => {
    const app = await startFakeApp((_req, res) => {
      res.statusCode = 401;
      res.end("{}");
    });
    try {
      const denied = await callTick({ url: app.url, secret: SECRET, timeoutSeconds: 5 });
      assert.equal(denied.ok, false);
      assert.equal(denied.status, 401);
    } finally {
      await app.close();
    }
    const down = await callTick({
      url: "http://127.0.0.1:9/api/internal/tick",
      secret: SECRET,
      timeoutSeconds: 5,
    });
    assert.equal(down.ok, false);
    assert.equal(typeof down.error, "string");
  });

  it("does not follow a redirect: the secret does not reach another address", async () => {
    const other = await startFakeApp();
    const app = await startFakeApp((_req, res) => {
      res.statusCode = 307;
      res.setHeader("location", other.url);
      res.end();
    });
    try {
      const outcome = await callTick({ url: app.url, secret: SECRET, timeoutSeconds: 5 });
      assert.equal(outcome.ok, false);
      assert.equal(outcome.status, 307);
      assert.equal(other.calls.length, 0);
    } finally {
      await app.close();
      await other.close();
    }
  });

  it("an app that does not answer in time stays as a failure", async () => {
    const app = await startFakeApp(() => {});
    try {
      const outcome = await callTick({ url: app.url, secret: SECRET, timeoutSeconds: 1 });
      assert.equal(outcome.ok, false);
    } finally {
      app.close();
    }
  });
});

describe("scheduler running", () => {
  it("calls on each interval until stopped, and never writes the secret", async () => {
    const app = await startFakeApp();
    const lines = [];
    const controller = new AbortController();
    // A short interval built by hand: the configuration requires at least 5 seconds.
    const config = { url: app.url, secret: SECRET, intervalSeconds: 0.05, timeoutSeconds: 5 };
    const done = runScheduler(config, {
      signal: controller.signal,
      log: (level, msg, fields) => lines.push(JSON.stringify({ level, msg, ...fields })),
    });
    await new Promise((resolve) => setTimeout(resolve, 230));
    // Each wait removes its listener when it ends: they do not pile up with the rounds.
    const listeners = getEventListeners(controller.signal, "abort").length;
    controller.abort();
    await done;
    await app.close();
    assert.ok(app.calls.length >= 3, `it called ${app.calls.length} times`);
    assert.ok(listeners <= 1, `${listeners} listeners were left`);
    assert.ok(lines.some((line) => line.includes('"scheduler.tick"')));
    assert.ok(lines.at(-1).includes("scheduler.stop"));
    assert.ok(!lines.join("\n").includes(SECRET));
  });
});
