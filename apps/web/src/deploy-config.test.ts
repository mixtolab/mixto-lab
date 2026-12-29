/**
 * Los archivos de despliegue (`deploy/`) le dan variables a la app. Si cambia la configuración
 * y no esos archivos, la app instalada no arrancaría: estas pruebas lo atrapan antes.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configSchema, loadConfig } from "@mixto/core";
import { databaseTransportProblems } from "@mixto/db";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

// Valores inventados para lo que el compose toma de .env.
const SAMPLE: Record<string, string> = {
  APP_URL: "https://bi.ejemplo.test",
  AUTH_SECRET: randomBytes(48).toString("base64"),
  TICK_SECRET: randomBytes(48).toString("base64"),
  MASTER_KEY: `k1:${randomBytes(32).toString("base64")}`,
};
const SAMPLE_DATABASE_URL = "postgres://mixto:clave@db:5432/mixto";

/** Variables que el compose le da a un servicio, con `${X:-d}` resuelto a `d` o al ejemplo. */
function composeEnvironment(compose: string, service: string): Record<string, string> {
  const lines = compose.split("\n");
  const start = lines.indexOf(`  ${service}:`);
  expect(start, `servicio ${service}`).toBeGreaterThan(-1);
  const env: Record<string, string> = {};
  let inside = false;
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line)) break;
    if (line === "    environment:") {
      inside = true;
      continue;
    }
    if (inside && /^ {4}\S/.test(line)) break;
    const match = /^ {6}([A-Z0-9_]+): (.*)$/.exec(line);
    if (!inside || !match) continue;
    const [, name = "", raw = ""] = match;
    const value = raw.trim();
    if (value === "*database-url") {
      env[name] = SAMPLE_DATABASE_URL;
      continue;
    }
    // Como el compose: cada `${...}` del valor se reemplaza, esté solo o dentro de una lista.
    env[name] = value.replace(
      /\$\{([A-Z0-9_]+)(?::-([^}]*)|:\?[^}]*)?\}/g,
      (_all, variable: string, fallback: string | undefined) => SAMPLE[variable] ?? fallback ?? "",
    );
  }
  return env;
}

function envFile(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) env[match[1] ?? ""] = match[2] ?? "";
  }
  return env;
}

describe("modo servidor (deploy/server/compose.yaml)", () => {
  const compose = read("deploy/server/compose.yaml");

  it("la app arranca con las variables que le da el compose", () => {
    const env = composeEnvironment(compose, "app");
    const config = loadConfig(env);
    expect(config.RUN_MODE).toBe("server");
    expect(config.INSTANCE_COUNT).toBe(2);
    expect(config.CACHE_DRIVER).toBe("postgres");
    expect(config.FILES_DRIVER).toBe("disk");
    expect(config.CLIENT_IP_HEADER).toBe("x-real-ip");
  });

  it("el compose solo nombra variables que la app conoce", () => {
    const known = new Set(Object.keys(configSchema.shape));
    for (const name of Object.keys(composeEnvironment(compose, "app"))) {
      expect(known.has(name), name).toBe(true);
    }
  });

  it("lo que la app lee de la base se puede fijar desde .env: el compose pasa cada DATABASE_*", () => {
    // El compose solo le da a la app las variables que nombra. Una `DATABASE_*` que falte aquí se
    // puede escribir en `.env` y no llega nunca: la app sigue con su valor por defecto, sin aviso
    // (revisión: los cuatro plazos del pool, ADR 0088).
    const env = composeEnvironment(compose, "app");
    const database = Object.keys(configSchema.shape).filter((name) => name.startsWith("DATABASE_"));
    expect(database).toContain("DATABASE_QUERY_TIMEOUT_SECONDS");
    for (const name of database) {
      expect(name in env, `falta ${name} en el servicio app de deploy/server/compose.yaml`).toBe(
        true,
      );
    }
    // Sin nada en `.env`, valen los valores por defecto de la app.
    const config = loadConfig(env);
    expect([
      config.DATABASE_CONNECT_TIMEOUT_SECONDS,
      config.DATABASE_QUERY_TIMEOUT_SECONDS,
      config.DATABASE_LONG_QUERY_TIMEOUT_SECONDS,
      config.DATABASE_KEEPALIVE_SECONDS,
    ]).toEqual([10, 30, 900, 30]);
  });

  it("lo que la app lee de Redis se puede fijar desde .env: el compose pasa cada REDIS_*, y la caché de fábrica sigue en la base", () => {
    // Lo mismo que con la base: una `REDIS_*` que falte aquí se escribe en `.env` y no llega nunca.
    const env = composeEnvironment(compose, "app");
    const redis = Object.keys(configSchema.shape).filter((name) => name.startsWith("REDIS_"));
    expect(redis).toContain("REDIS_COMMAND_TIMEOUT_SECONDS");
    for (const name of redis) {
      expect(name in env, `falta ${name} en el servicio app de deploy/server/compose.yaml`).toBe(
        true,
      );
    }
    expect(env.CACHE_DRIVER).toBe("postgres");
    expect(loadConfig(env).REDIS_COMMAND_TIMEOUT_SECONDS).toBe(3);
  });

  it("la base del compose va declarada: la app y la migración la aceptan sin cifrar", () => {
    for (const service of ["app", "migrate"]) {
      const env = composeEnvironment(compose, service);
      const networks = (env.PLAINTEXT_NETWORKS ?? "").split(",").filter((item) => item !== "");
      expect(networks, service).toEqual(["db"]);
      expect(
        databaseTransportProblems({
          DATABASE_URL: env.DATABASE_URL ?? "",
          PLAINTEXT_NETWORKS: networks,
        }),
        service,
      ).toEqual([]);
    }
  });

  it("con CACHE_DRIVER=redis y su dirección en .env, la app arranca; sin la dirección, no", () => {
    const env = composeEnvironment(compose, "app");
    // Lo que pide la guía junto a `REDIS_URL`: declarar `redis`, la red interna del compose.
    const withRedis = {
      ...env,
      CACHE_DRIVER: "redis",
      REDIS_URL: "redis://:clave@redis:6379",
      PLAINTEXT_NETWORKS: "redis",
    };
    const config = loadConfig(withRedis);
    expect(config.CACHE_DRIVER).toBe("redis");
    expect(config.RUN_MODE).toBe("server");
    expect(() => loadConfig({ ...withRedis, REDIS_URL: "" })).toThrow(/REDIS_URL/);
    expect(() => loadConfig({ ...withRedis, REDIS_URL: "redis://:clave@redis:nope" })).toThrow(
      /REDIS_URL/,
    );
  });

  it("el Redis del compose se declara, no se adivina: sin `redis` en PLAINTEXT_NETWORKS la app no arranca", () => {
    const env = composeEnvironment(compose, "app");
    // De fábrica solo va la base del compose, y la guía pide sumar `redis` con `REDIS_URL`.
    expect(env.PLAINTEXT_NETWORKS).toBe("db,");
    const guide = read("docs/deployment/server.md");
    expect(guide).toContain("PLAINTEXT_NETWORKS=redis");
    const withRedis = { ...env, CACHE_DRIVER: "redis", REDIS_URL: "redis://:clave@redis:6379" };
    expect(() => loadConfig(withRedis)).toThrow(/REDIS_URL[\s\S]*PLAINTEXT_NETWORKS/);
    expect(loadConfig({ ...withRedis, PLAINTEXT_NETWORKS: "redis" }).CACHE_DRIVER).toBe("redis");
    // Con cifrado no hace falta declarar nada.
    expect(loadConfig({ ...withRedis, REDIS_URL: "rediss://:clave@redis:6379" }).CACHE_DRIVER).toBe(
      "redis",
    );
  });

  it("el Redis del compose es opcional: va en un perfil, con la imagen fijada, con clave y sin puertos", () => {
    const lines = compose.split("\n");
    const start = lines.indexOf("  redis:");
    expect(start, "servicio redis").toBeGreaterThan(-1);
    const end = lines.findIndex((line, i) => i > start && /^ {2}\S/.test(line));
    const block = lines.slice(start, end === -1 ? undefined : end).join("\n");
    expect(block).toMatch(/profiles: \["redis"\]/);
    // Una versión exacta, no una etiqueta que se mueve.
    expect(block).toMatch(/image: redis:\d+\.\d+\.\d+(-alpine)?$/m);
    expect(block).toContain("--requirepass");
    expect(block).not.toMatch(/^\s+ports:/m);
    // Ningún otro servicio depende de él: sin el perfil, el compose es el de siempre.
    expect(compose.replace(block, "")).not.toMatch(
      /depends_on:[^\n]*\n(\s+[a-z]+:\n\s+condition[^\n]*\n)*\s+redis:/,
    );
    expect(compose.replace(block, "")).not.toMatch(/^\s+- redis$/m);
  });

  it("la cabecera de la dirección que lee la app es la que pone el proxy", () => {
    const caddy = read("deploy/server/Caddyfile");
    expect(caddy).toMatch(/header_up X-Real-IP \{remote_host\}/);
    // Y el punto de entrada de tareas no queda abierto hacia afuera.
    expect(caddy).toMatch(/@internal path \/api\/internal\/\*\n\s*respond @internal 404/);
  });

  it("el programador y la app usan el mismo secreto de tareas", () => {
    expect(composeEnvironment(compose, "scheduler").TICK_SECRET).toBe(SAMPLE.TICK_SECRET);
  });
});

describe("modo serverless (deploy/serverless/serverless.env.example)", () => {
  const example = envFile(read("deploy/serverless/serverless.env.example"));
  // La cabecera de la dirección depende de la plataforma: el ejemplo la deja para llenar, como los
  // secretos (ADR 0133). Un nombre inventado.
  const filled = {
    ...example,
    ...SAMPLE,
    S3_ACCESS_KEY_ID: "llave",
    S3_SECRET_ACCESS_KEY: "x",
    CLIENT_IP_HEADER: "x-direccion-inventada",
  };

  it("con los secretos puestos, el ejemplo pasa la validación", () => {
    const config = loadConfig(filled);
    expect(config.RUN_MODE).toBe("serverless");
    expect(config.FILES_DRIVER).toBe("s3");
    expect(config.CACHE_DRIVER).toBe("postgres");
  });

  it("el ejemplo solo nombra variables que la app conoce", () => {
    const known = new Set(Object.keys(configSchema.shape));
    for (const name of Object.keys(example)) expect(known.has(name), name).toBe(true);
  });

  it("con la caché en Redis arranca, y sin su dirección no", () => {
    const withRedis = {
      ...filled,
      CACHE_DRIVER: "redis",
      REDIS_URL: "rediss://:clave@redis.ejemplo.test:6379",
    };
    expect(loadConfig(withRedis).CACHE_DRIVER).toBe("redis");
    expect(() => loadConfig({ ...withRedis, REDIS_URL: "" })).toThrow(/REDIS_URL/);
    // Los plazos del ejemplo (comentados) son los de la app.
    expect(read("deploy/serverless/serverless.env.example")).toContain(
      "# REDIS_COMMAND_TIMEOUT_SECONDS=",
    );
  });

  it("la base del ejemplo pide TLS verificado, con verify-full, y sin eso la app no arranca (ADR 0120)", () => {
    expect(example.DATABASE_URL).toContain("sslmode=verify-full");
    const config = loadConfig(filled);
    expect(databaseTransportProblems(config)).toEqual([]);
    const withoutTls = { ...config, DATABASE_URL: example.DATABASE_URL?.split("?")[0] ?? "" };
    expect(databaseTransportProblems(withoutTls).map((p) => p.variable)).toEqual(["DATABASE_URL"]);
    // Las guías recomiendan verify-full, no require: en pg 9 require deja de verificar.
    for (const guide of ["docs/installation.md", "docs/deployment/serverless.md"]) {
      expect(read(guide), guide).toContain("sslmode=verify-full");
    }
  });

  it("sin CLIENT_IP_HEADER no arranca, y el error la nombra y dice qué hacer (ADR 0133)", () => {
    // El ejemplo la deja vacía para que la llene quien instala: tal cual, no arranca.
    expect(example.CLIENT_IP_HEADER).toBe("");
    const attempt = () => loadConfig({ ...filled, CLIENT_IP_HEADER: "" });
    expect(attempt).toThrow(/CLIENT_IP_HEADER is required when RUN_MODE=serverless/);
    expect(attempt).toThrow(/header in which the platform puts the address/);
    expect(attempt).toThrow(/docs\/deployment\/serverless\.md/);
    // La guía lo dice, con la nota para quien ya tiene una instalación y actualiza.
    const guide = read("docs/deployment/serverless.md");
    expect(guide).toContain("CLIENT_IP_HEADER");
    expect(guide).toMatch(/If you already have an installation/);
  });

  it("sin disco ni memoria compartida: con cualquiera de los dos no arranca", () => {
    expect(() => loadConfig({ ...filled, FILES_DRIVER: "disk" })).toThrow(/FILES_DRIVER/);
    expect(() => loadConfig({ ...filled, CACHE_DRIVER: "memory" })).toThrow(/CACHE_DRIVER/);
  });
});

/** Nombres de variables de entorno citados en la sección de configuración de `docs/installation.md`. */
function installationGuideVariables(markdown: string): string[] {
  const start = markdown.indexOf("## 2. Write the configuration");
  const end = markdown.indexOf("## 3. Create the tables");
  expect(start, "sección 2 de docs/installation.md").toBeGreaterThan(-1);
  expect(end, "sección 3 de docs/installation.md").toBeGreaterThan(start);
  const section = markdown.slice(start, end);
  const found = new Set<string>();
  for (const match of section.matchAll(/`([A-Z][A-Z0-9_]+)`/g)) {
    // Las `NODE_*` son de Node, no de la configuración de la app: no van en su ejemplo.
    if (match[1] && !match[1].startsWith("NODE_")) found.add(match[1]);
  }
  return [...found].sort();
}

describe("ejemplo de entorno (apps/web/.env.example)", () => {
  const example = envFile(read("apps/web/.env.example"));
  const guideVars = installationGuideVariables(read("docs/installation.md"));

  it("trae todas las variables que nombra docs/installation.md", () => {
    expect(guideVars.length).toBeGreaterThan(0);
    for (const name of guideVars) {
      expect(name in example, `falta ${name} en apps/web/.env.example`).toBe(true);
    }
  });

  it("solo nombra variables que la app conoce", () => {
    const known = new Set(Object.keys(configSchema.shape));
    for (const name of Object.keys(example)) expect(known.has(name), name).toBe(true);
  });

  it("con los secretos puestos, el ejemplo pasa la validación", () => {
    const config = loadConfig({ ...example, ...SAMPLE });
    expect(config.RUN_MODE).toBe("server");
    expect(config.CACHE_DRIVER).toBe("postgres");
    expect(config.FILES_DRIVER).toBe("disk");
  });
});
