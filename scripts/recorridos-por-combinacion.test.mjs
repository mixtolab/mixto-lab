import assert from "node:assert/strict";
import { test } from "node:test";
import { DRIVERS, ENV_TS_CHANGE, plan } from "./recorridos-por-combinacion.mjs";

const completo = {
  TEST_S3_ENDPOINT: "http://s3.ejemplo.test",
  TEST_REDIS_URL: "redis://r.ejemplo.test",
};

test("con todo, los tres adaptadores se corren", () => {
  const items = plan({ envTs: "FLOWS_CACHE_DRIVER", env: completo });
  assert.deepEqual(
    items.map((i) => i.driver),
    DRIVERS,
  );
  assert.ok(items.every((i) => i.run));
});

test("mientras env.ts no lea la variable, solo Postgres se corre (otro sería un verde sin sentido)", () => {
  const items = plan({ envTs: "export const x = 1;", env: completo });
  assert.deepEqual(
    items.filter((i) => i.run).map((i) => i.driver),
    ["postgres"],
  );
  for (const i of items.filter((e) => !e.run)) assert.match(i.reason, /env\.ts/);
});

test("sin S3 no se corre nada: no hay modo serverless y no se salta callado", () => {
  const items = plan({
    envTs: "FLOWS_CACHE_DRIVER",
    env: { TEST_REDIS_URL: "redis://r.ejemplo.test" },
  });
  assert.ok(items.every((i) => !i.run && /S3/.test(i.reason)));
});

test("Redis pide su servicio, y un adaptador desconocido se rechaza", () => {
  const items = plan({
    envTs: "FLOWS_CACHE_DRIVER",
    env: { TEST_S3_ENDPOINT: "http://s3.ejemplo.test" },
    only: ["redis", "memcached"],
  });
  assert.match(items[0].reason, /TEST_REDIS_URL/);
  assert.match(items[1].reason, /desconocido/);
});

test("lo que se le pide a env.ts está dicho", () => {
  assert.match(ENV_TS_CHANGE, /FLOWS_CACHE_DRIVER/);
  assert.match(ENV_TS_CHANGE, /serverless/);
});

// Lo que de verdad llega a la app: que cada combinación de modo y adaptador levante lo que dice.
// `env.ts` lee la variable al armar el entorno, así que se importa una vez y se cambia `process.env`.
process.env.TEST_S3_ENDPOINT = "http://s3.ejemplo.test";
process.env.TEST_S3_BUCKET = "bucket-inventado";
const entorno = await import("../apps/web/e2e/env.ts");

function conAdaptador(driver, redis, hacer) {
  const antes = { driver: process.env.FLOWS_CACHE_DRIVER, redis: process.env.FLOWS_REDIS_URL };
  const poner = (valores) => {
    if (valores.driver === undefined) delete process.env.FLOWS_CACHE_DRIVER;
    else process.env.FLOWS_CACHE_DRIVER = valores.driver;
    if (valores.redis === undefined) delete process.env.FLOWS_REDIS_URL;
    else process.env.FLOWS_REDIS_URL = valores.redis;
  };
  poner({ driver, redis });
  try {
    return hacer();
  } finally {
    poner(antes);
  }
}

const REDIS = "redis://localhost:6379";

test("env.ts: sin variable, todas las instalaciones usan Postgres, como siempre", () => {
  for (const instalacion of [entorno.FLOWS, entorno.FLOWS_SERVERLESS]) {
    const e = conAdaptador(undefined, undefined, () => entorno.appEnvironment("/x", instalacion));
    assert.equal(e.CACHE_DRIVER, "postgres");
    assert.equal(e.REDIS_URL, undefined);
  }
});

test("env.ts: memoria en servidor; en serverless no existe y se queda en Postgres", () => {
  const servidor = conAdaptador("memory", undefined, () =>
    entorno.appEnvironment("/x", entorno.FLOWS),
  );
  assert.equal(servidor.RUN_MODE, "server");
  assert.equal(servidor.CACHE_DRIVER, "memory");
  const sinServidor = conAdaptador("memory", undefined, () =>
    entorno.appEnvironment("/x", entorno.FLOWS_SERVERLESS),
  );
  assert.equal(sinServidor.RUN_MODE, "serverless");
  assert.equal(sinServidor.CACHE_DRIVER, "postgres");
});

test("env.ts: Redis en los dos modos, con una base distinta por instalación", () => {
  const vistas = new Set();
  for (const instalacion of [
    entorno.FLOWS,
    entorno.FLOWS_WITH_MAIL,
    entorno.FLOWS_SERVERLESS,
    entorno.FLOWS_WITH_OIDC,
  ]) {
    const e = conAdaptador("redis", REDIS, () => entorno.appEnvironment("/x", instalacion));
    assert.equal(e.CACHE_DRIVER, "redis");
    assert.match(e.REDIS_URL, /^redis:\/\/localhost:6379\/[1-9]$/);
    vistas.add(e.REDIS_URL);
  }
  assert.equal(vistas.size, 4);
});

test("env.ts: Redis sin dirección y un adaptador desconocido se rechazan, no caen en Postgres", () => {
  assert.throws(
    () => conAdaptador("redis", undefined, () => entorno.appEnvironment("/x", entorno.FLOWS)),
    /FLOWS_REDIS_URL/,
  );
  assert.throws(
    () => conAdaptador("memcached", undefined, () => entorno.appEnvironment("/x", entorno.FLOWS)),
    /FLOWS_CACHE_DRIVER/,
  );
});
