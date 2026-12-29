import assert from "node:assert/strict";
import { test } from "node:test";
import { DRIVERS, ENV_TS_CHANGE, plan } from "./e2e-by-combination.mjs";

const fullName = {
  TEST_S3_ENDPOINT: "http://s3.ejemplo.test",
  TEST_REDIS_URL: "redis://r.ejemplo.test",
};

test("with everything, the three adapters are run", () => {
  const items = plan({ envTs: "FLOWS_CACHE_DRIVER", env: fullName });
  assert.deepEqual(
    items.map((i) => i.driver),
    DRIVERS,
  );
  assert.ok(items.every((i) => i.run));
});

test("while env.ts does not read the variable, only Postgres is run (another would be a meaningless green)", () => {
  const items = plan({ envTs: "export const x = 1;", env: fullName });
  assert.deepEqual(
    items.filter((i) => i.run).map((i) => i.driver),
    ["postgres"],
  );
  for (const i of items.filter((e) => !e.run)) assert.match(i.reason, /env\.ts/);
});

test("without S3 nothing is run: there is no serverless mode and it is not skipped quietly", () => {
  const items = plan({
    envTs: "FLOWS_CACHE_DRIVER",
    env: { TEST_REDIS_URL: "redis://r.ejemplo.test" },
  });
  assert.ok(items.every((i) => !i.run && /S3/.test(i.reason)));
});

test("Redis asks for its service, and an unknown adapter is rejected", () => {
  const items = plan({
    envTs: "FLOWS_CACHE_DRIVER",
    env: { TEST_S3_ENDPOINT: "http://s3.ejemplo.test" },
    only: ["redis", "memcached"],
  });
  assert.match(items[0].reason, /TEST_REDIS_URL/);
  assert.match(items[1].reason, /unknown/);
});

test("what is asked of env.ts is said", () => {
  assert.match(ENV_TS_CHANGE, /FLOWS_CACHE_DRIVER/);
  assert.match(ENV_TS_CHANGE, /serverless/);
});

// What really reaches the app: that each combination of mode and adapter brings up what it says.
// `env.ts` reads the variable when building the environment, so it is imported once and `process.env` is changed.
process.env.TEST_S3_ENDPOINT = "http://s3.ejemplo.test";
process.env.TEST_S3_BUCKET = "bucket-inventado";
const environment = await import("../apps/web/e2e/env.ts");

function withAdapter(driver, redis, make) {
  const before = { driver: process.env.FLOWS_CACHE_DRIVER, redis: process.env.FLOWS_REDIS_URL };
  const set = (values) => {
    if (values.driver === undefined) delete process.env.FLOWS_CACHE_DRIVER;
    else process.env.FLOWS_CACHE_DRIVER = values.driver;
    if (values.redis === undefined) delete process.env.FLOWS_REDIS_URL;
    else process.env.FLOWS_REDIS_URL = values.redis;
  };
  set({ driver, redis });
  try {
    return make();
  } finally {
    set(before);
  }
}

const REDIS = "redis://localhost:6379";

test("env.ts: with no variable, all installations use Postgres, as always", () => {
  for (const installation of [environment.FLOWS, environment.FLOWS_SERVERLESS]) {
    const e = withAdapter(undefined, undefined, () =>
      environment.appEnvironment("/x", installation),
    );
    assert.equal(e.CACHE_DRIVER, "postgres");
    assert.equal(e.REDIS_URL, undefined);
  }
});

test("env.ts: memory in server; in serverless it does not exist and stays on Postgres", () => {
  const server = withAdapter("memory", undefined, () =>
    environment.appEnvironment("/x", environment.FLOWS),
  );
  assert.equal(server.RUN_MODE, "server");
  assert.equal(server.CACHE_DRIVER, "memory");
  const serverless = withAdapter("memory", undefined, () =>
    environment.appEnvironment("/x", environment.FLOWS_SERVERLESS),
  );
  assert.equal(serverless.RUN_MODE, "serverless");
  assert.equal(serverless.CACHE_DRIVER, "postgres");
});

test("env.ts: Redis in both modes, with a different database per installation", () => {
  const seenViews = new Set();
  for (const installation of [
    environment.FLOWS,
    environment.FLOWS_WITH_MAIL,
    environment.FLOWS_SERVERLESS,
    environment.FLOWS_WITH_OIDC,
  ]) {
    const e = withAdapter("redis", REDIS, () => environment.appEnvironment("/x", installation));
    assert.equal(e.CACHE_DRIVER, "redis");
    assert.match(e.REDIS_URL, /^redis:\/\/localhost:6379\/[1-9]$/);
    seenViews.add(e.REDIS_URL);
  }
  assert.equal(seenViews.size, 4);
});

test("env.ts: Redis with no address and an unknown adapter are rejected, they do not fall back to Postgres", () => {
  assert.throws(
    () =>
      withAdapter("redis", undefined, () => environment.appEnvironment("/x", environment.FLOWS)),
    /FLOWS_REDIS_URL/,
  );
  assert.throws(
    () =>
      withAdapter("memcached", undefined, () =>
        environment.appEnvironment("/x", environment.FLOWS),
      ),
    /FLOWS_CACHE_DRIVER/,
  );
});
