import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { callTick, readSchedulerConfig, runScheduler } from "./scheduler.mjs";

const SECRET = "secreto-del-programador-inventado-para-pruebas";

/** Un punto de entrada de prueba que anota cada llamada y responde como la app. */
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

describe("configuración del programador", () => {
  it("nombra cada variable con problema", () => {
    const read = readSchedulerConfig({ TICK_INTERVAL_SECONDS: "2" });
    assert.equal(read.ok, false);
    assert.deepEqual(
      read.problems.map((p) => p.variable),
      ["TICK_URL", "TICK_SECRET", "TICK_INTERVAL_SECONDS"],
    );
  });

  it("rechaza una dirección que no es http ni https, o que trae usuario", () => {
    for (const url of ["ftp://x.test/tick", "no es una dirección", "https://u:p@x.test/tick"]) {
      const read = readSchedulerConfig({ TICK_URL: url, TICK_SECRET: SECRET });
      assert.equal(read.ok, false, url);
      assert.equal(read.problems[0].variable, "TICK_URL");
    }
  });

  it("toma los valores por defecto y no repite el secreto en los problemas", () => {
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
    const short = readSchedulerConfig({ TICK_URL: "https://x.test/tick", TICK_SECRET: "corto" });
    assert.equal(short.ok, false);
    assert.ok(!JSON.stringify(short.problems).includes("corto"));
  });
});

describe("llamada al punto de entrada", () => {
  it("llama con POST y el secreto, y entrega lo que responde la app", async () => {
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

  it("un 401 o una app caída no lanzan: quedan como falla", async () => {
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

  it("no sigue una redirección: el secreto no llega a otra dirección", async () => {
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

  it("una app que no responde a tiempo queda como falla", async () => {
    const app = await startFakeApp(() => {});
    try {
      const outcome = await callTick({ url: app.url, secret: SECRET, timeoutSeconds: 1 });
      assert.equal(outcome.ok, false);
    } finally {
      app.close();
    }
  });
});

describe("programador corriendo", () => {
  it("llama en cada intervalo hasta que lo detienen, y nunca escribe el secreto", async () => {
    const app = await startFakeApp();
    const lines = [];
    const controller = new AbortController();
    // Un intervalo corto armado a mano: la configuración exige al menos 5 segundos.
    const config = { url: app.url, secret: SECRET, intervalSeconds: 0.05, timeoutSeconds: 5 };
    const done = runScheduler(config, {
      signal: controller.signal,
      log: (level, msg, fields) => lines.push(JSON.stringify({ level, msg, ...fields })),
    });
    await new Promise((resolve) => setTimeout(resolve, 230));
    // Cada espera quita su oyente al terminar: no se acumulan con las vueltas.
    const listeners = getEventListeners(controller.signal, "abort").length;
    controller.abort();
    await done;
    await app.close();
    assert.ok(app.calls.length >= 3, `llamó ${app.calls.length} veces`);
    assert.ok(listeners <= 1, `quedaron ${listeners} oyentes`);
    assert.ok(lines.some((line) => line.includes('"scheduler.tick"')));
    assert.ok(lines.at(-1).includes("scheduler.stop"));
    assert.ok(!lines.join("\n").includes(SECRET));
  });
});
