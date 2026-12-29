// End-to-end test of the server mode image (`deploy/server/Dockerfile`):
// it builds the real image, applies its migrations against a temporary Postgres, brings up the
// standalone server and runs each installed connector's case inside the image.
//
// The cases do not live here: each connector brings its own in `packages/connector-<id>/imagen/caso.mjs`
// and this test discovers them like the app's registry (`scripts/image-cases.mjs`, ADR 0087).
// Adding a connector does not force anyone to touch this file or anything in `deploy/`; an installed
// connector without a case makes it fail and names the connector. When it runs in CI and in the local check
// is decided by `scripts/image-affected.mjs`.
//
// How to run it:
//   node --test deploy/server/image-connectors.test.mjs
//
// Optional variables:
//   NODE_IMAGE         Node base image (by default the one declared in the Dockerfile)
//   POSTGRES_IMAGE     Postgres image for the test (by default postgres:16)
//   SERVER_DOCKERFILE  path to the Dockerfile to test (by default deploy/server/Dockerfile)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { compareWithImage, loadCases } from "../../scripts/image-cases.mjs";
import { requestJson } from "../../scripts/image-requests.mjs";
import {
  findTestWidgets,
  TEST_WIDGET_MARK,
  testWidgetMarks,
} from "../../scripts/test-widgets-in-build.mjs";

const REPO = join(import.meta.dirname, "..", "..");
const readEnv = (name) => process.env[name];
const DOCKERFILE = resolve(REPO, readEnv("SERVER_DOCKERFILE") ?? "deploy/server/Dockerfile");
const POSTGRES_IMAGE = readEnv("POSTGRES_IMAGE") ?? "postgres:16";
const WORKSPACE_SLUG = "image-test";
const MOCK_HOST = "mock-sources";
const MOCK_PORT = 8080;
// How long we wait for a case's server to finish getting ready. It is only a net against a
// hang: the first time its image has to be downloaded and its database created.
const SERVICE_TIMEOUT_MS = 300_000;

// The cases of the installed connectors. If one is missing, the error names the connector: it is kept
// so that a test says it and it is not lost while loading the file.
let cases = [];
let casesError;
try {
  cases = await loadCases(REPO);
} catch (error) {
  casesError = error;
}

function defaultNodeImage() {
  const text = readFileSync(DOCKERFILE, "utf8");
  const match = /^ARG\s+NODE_IMAGE=(.+)$/m.exec(text);
  return match?.[1]?.trim() ?? "node:24.22.3-bookworm-slim";
}

const NODE_IMAGE = readEnv("NODE_IMAGE") ?? defaultNodeImage();

function docker(args, options = {}) {
  const result = spawnSync("docker", args, {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(
      `docker ${args.join(" ")} failed (code ${result.status}):\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    );
  }
  return result.stdout ?? "";
}

function dockerQuiet(args) {
  spawnSync("docker", args, { cwd: REPO, stdio: "ignore" });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(description, check, timeoutMs = 60_000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ""}`,
  );
}

/** Signs the session cookie value with the same HMAC-SHA256 scheme as better-auth. */
function signedSessionCookie(token, secret) {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `mixto.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

/**
 * Minimal HTTP server for the sources that do not run locally. It runs inside a Node container
 * on the same Docker network as the app. It knows of no connector: each one brings its mock
 * source (`imagen/fuente-simulada.mjs`, a standalone module whose `default` serves requests) and the
 * test passes them in `FUENTES` as `{ id: module in base64 }`. The one of connector `<id>` serves
 * under `/<id>/`.
 */
const MOCK_SOURCES_SCRIPT = `
import { createServer } from "node:http";

const handlers = {};
for (const [id, source] of Object.entries(JSON.parse(process.env.FUENTES ?? "{}"))) {
  const module = await import("data:text/javascript;base64," + source);
  handlers[id] = module.default;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch { resolve({ raw: text }); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://mock-sources:8080");
  if (url.pathname === "/ready") return sendJson(res, 200, { ok: true });
  const [, id = "", ...rest] = url.pathname.split("/");
  const handler = handlers[id];
  if (handler) {
    const request = {
      path: "/" + rest.join("/"),
      search: url.search,
      method: req.method,
      headers: req.headers,
      readJson,
      sendJson,
    };
    try {
      if (await handler(req, res, request)) return;
    } catch (error) {
      return sendJson(res, 500, { error: "mock_source", message: String(error) });
    }
  }
  return sendJson(res, 404, { error: "not_found", path: url.pathname });
});

server.listen(${MOCK_PORT}, "0.0.0.0");
`;

describe("server mode image: installed connectors", { timeout: 900_000 }, () => {
  const suffix = randomBytes(4).toString("hex");
  const imageTag = `mixto-img-test:${suffix}`;
  const networkName = `mixto-img-net-${suffix}`;
  const dbName = `mixto-img-db-${suffix}`;
  const mockName = `mixto-img-mock-${suffix}`;
  const appName = `mixto-img-app-${suffix}`;
  // The servers the cases declare (`servicio`): one container per connector, on the network.
  const services = cases
    .filter((item) => item.service !== null)
    .map((item) => ({
      id: item.connectorId,
      name: `mixto-img-${item.connectorId}-${suffix}`,
      host: `source-${item.connectorId}`,
      ...item.service,
    }));
  const dbPassword = randomBytes(16).toString("hex");
  const authSecret = randomBytes(48).toString("base64");
  const tickSecret = randomBytes(48).toString("base64");
  const masterKey = `k1:${randomBytes(32).toString("base64")}`;
  const sessionToken = randomBytes(32).toString("hex");
  const cookie = signedSessionCookie(sessionToken, authSecret);

  let baseUrl = "";
  let installedIds = [];

  // Each request over a new connection: a kept one may have been closed by the app (see
  // `scripts/image-requests.mjs`).
  const api = (path, options = {}) =>
    requestJson(`${baseUrl}${path}`, {
      ...options,
      headers: { cookie, ...(options.headers ?? {}) },
    });

  before(async () => {
    // Without each connector's case there is nothing to run: it fails before building the image.
    if (casesError) throw casesError;

    // Check that Docker answers before starting.
    execFileSync("docker", ["info"], { stdio: "ignore" });

    // 1. Build the real server mode image.
    docker([
      "build",
      "-f",
      DOCKERFILE,
      "--build-arg",
      `NODE_IMAGE=${NODE_IMAGE}`,
      "-t",
      imageTag,
      ".",
    ]);

    // 2. Ephemeral network for the database, the mock sources and the app.
    docker(["network", "create", networkName]);

    // The cases' servers are launched now, so they get ready while the rest goes on.
    for (const service of services) {
      docker([
        "run",
        "-d",
        "--name",
        service.name,
        "--network",
        networkName,
        "--network-alias",
        service.host,
        ...Object.entries(service.entorno ?? {}).flatMap(([key, value]) => [
          "-e",
          `${key}=${value}`,
        ]),
        service.imagen,
      ]);
    }

    // 3. Temporary Postgres.
    docker([
      "run",
      "-d",
      "--name",
      dbName,
      "--network",
      networkName,
      "--network-alias",
      "db",
      "-e",
      "POSTGRES_USER=mixto",
      "-e",
      "POSTGRES_DB=mixto",
      "-e",
      `POSTGRES_PASSWORD=${dbPassword}`,
      POSTGRES_IMAGE,
    ]);

    // Ready over TCP, as the migrations and the app reach it. While the Postgres image
    // initializes the database it runs a temporary server that only listens on the local socket: `pg_isready`
    // without `-h` already answers yes and then that server shuts down to make way for the real one. Under
    // load, the migrations fell into that gap with ECONNREFUSED.
    await waitFor("Postgres ready", () => {
      const check = spawnSync("docker", [
        "exec",
        dbName,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "mixto",
        "-d",
        "mixto",
      ]);
      return check.status === 0;
    });

    const databaseUrl = `postgres://mixto:${dbPassword}@db:5432/mixto`;

    // 4. Apply migrations using the image's own `ops/migrate.mjs` bundle.
    docker([
      "run",
      "--rm",
      "--network",
      networkName,
      "-e",
      `DATABASE_URL=${databaseUrl}`,
      "-e",
      "PLAINTEXT_NETWORKS=db",
      imageTag,
      "node",
      "ops/migrate.mjs",
    ]);

    // The image carries what `install.sh` runs before updating.
    docker([
      "run",
      "--rm",
      "--network",
      networkName,
      "-e",
      `DATABASE_URL=${databaseUrl}`,
      "-e",
      "PLAINTEXT_NETWORKS=db",
      "-e",
      "APP_URL=https://bi.example.test",
      "-e",
      `AUTH_SECRET=${authSecret}`,
      "-e",
      `TICK_SECRET=${tickSecret}`,
      "-e",
      `MASTER_KEY=${masterKey}`,
      "-e",
      "FILES_DIR=/data/files",
      imageTag,
      "node",
      "ops/check-config.mjs",
    ]);

    // 5. Seed the owner, the workspace and the session. Each source's data is seeded by its case.
    const userId = randomUUID();
    const workspaceId = randomUUID();
    const memberId = randomUUID();
    const sessionId = randomUUID();
    const seedSql = `
      INSERT INTO "user" (id, name, email, email_verified)
      VALUES ('${userId}', 'Ana Test', 'ana@example.test', true);
      INSERT INTO workspace (id, slug, name, timezone, locale, currency, week_start)
      VALUES ('${workspaceId}', '${WORKSPACE_SLUG}', 'Test workspace', 'UTC', 'es', 'XXX', 1);
      INSERT INTO member (id, workspace_id, user_id, role)
      VALUES ('${memberId}', '${workspaceId}', '${userId}', 'owner');
      INSERT INTO session (id, user_id, token, expires_at)
      VALUES ('${sessionId}', '${userId}', '${sessionToken}', now() + interval '1 day');
    `;
    docker(["exec", "-i", dbName, "psql", "-v", "ON_ERROR_STOP=1", "-U", "mixto", "-d", "mixto"], {
      input: seedSql,
    });

    // 6. Mock sources of the connectors that bring their own, on the same Docker network.
    // The image just built is used so as not to depend on downloading another Node image.
    const sources = Object.fromEntries(
      cases
        .filter((item) => item.source !== null)
        .map((item) => [item.connectorId, readFileSync(item.source).toString("base64")]),
    );
    docker([
      "run",
      "-d",
      "--name",
      mockName,
      "--network",
      networkName,
      "--network-alias",
      "mock-sources",
      "--no-healthcheck",
      "-e",
      `FUENTES=${JSON.stringify(sources)}`,
      imageTag,
      "node",
      "--input-type=module",
      "-e",
      MOCK_SOURCES_SCRIPT,
    ]);

    await waitFor("mock sources ready", () => {
      const check = spawnSync("docker", [
        "exec",
        mockName,
        "node",
        "-e",
        'fetch("http://127.0.0.1:8080/ready").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))',
      ]);
      return check.status === 0;
    });

    for (const service of services) {
      await waitFor(
        `the server of ${service.id} ready`,
        () => spawnSync("docker", ["exec", service.name, ...service.listo]).status === 0,
        SERVICE_TIMEOUT_MS,
      );
    }

    // 7. Start the app from the built image on a free localhost port.
    docker([
      "run",
      "-d",
      "--name",
      appName,
      "--network",
      networkName,
      "-p",
      "127.0.0.1:0:3000",
      "-e",
      "RUN_MODE=server",
      "-e",
      "INSTANCE_COUNT=1",
      "-e",
      `DATABASE_URL=${databaseUrl}`,
      "-e",
      "PLAINTEXT_NETWORKS=db",
      "-e",
      "APP_URL=http://127.0.0.1:3000",
      "-e",
      `AUTH_SECRET=${authSecret}`,
      "-e",
      `TICK_SECRET=${tickSecret}`,
      "-e",
      `MASTER_KEY=${masterKey}`,
      "-e",
      "CACHE_DRIVER=postgres",
      "-e",
      "FILES_DRIVER=disk",
      "-e",
      "FILES_DIR=/data/files",
      "-e",
      "CONNECTOR_PRIVATE_NETWORKS=allow",
      // The Postgres case reads from the same database as the app (`db:5432`): it is the case of whoever has
      // their data on the same server, and their way out is to open only the database (ADR 0121).
      "-e",
      "CONNECTOR_INSTALLATION_ALLOW=database",
      // With the runtime variable on: the image is built without the test widgets, so
      // it has nothing to register (ADR 0166).
      "-e",
      "ENABLE_TEST_WIDGETS=1",
      imageTag,
    ]);

    const mapped = docker(["port", appName, "3000/tcp"]).trim().split("\n")[0]?.trim() ?? "";
    assert.ok(mapped.includes(":"), `the published port could not be read: "${mapped}"`);
    baseUrl = `http://${mapped}`;

    try {
      await waitFor("healthy app (/api/health)", async () => {
        const health = await requestJson(`${baseUrl}/api/health`);
        return health.status >= 200 && health.status < 300 && health.json?.status === "ok";
      });
    } catch (error) {
      const logs = spawnSync("docker", ["logs", "--tail", "80", appName], { encoding: "utf8" });
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n--- logs app ---\n${logs.stdout ?? ""}${logs.stderr ?? ""}`,
      );
    }

    // Check which connectors the running image announces.
    const listed = await api(`/api/w/${WORKSPACE_SLUG}/connectors`);
    assert.equal(listed.status, 200, `GET connectors failed: ${listed.text}`);
    installedIds = listed.json.connectors.map((c) => c.id).sort();
  });

  after(() => {
    // `-v`: with their anonymous volumes, which the image of a database server usually declares.
    dockerQuiet(["rm", "-f", "-v", appName, mockName, dbName, ...services.map((s) => s.name)]);
    dockerQuiet(["network", "rm", networkName]);
    dockerQuiet(["rmi", "-f", imageTag]);
  });

  it("covers every connector installed in the image", () => {
    assert.ok(installedIds.length > 0, "the image did not expose any installed connector");
    assert.deepEqual(compareWithImage(cases, installedIds), []);
  });

  // The image is built without `MIXTO_BUILD_TEST_WIDGETS`: their code is not there, so not even with
  // `ENABLE_TEST_WIDGETS=1`, which the app starts with here, do those types exist (ADR 0166).
  it("not even with ENABLE_TEST_WIDGETS=1 is a test widget published", async () => {
    const box = { x: 0, y: 0, w: 12, h: 2 };
    const post = (path, body) =>
      api(`/api/w/${WORKSPACE_SLUG}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
        body: JSON.stringify(body),
      });
    const created = await post("/pages", {
      name: "With a test widget",
      slug: "with-test-widget",
      document: {
        schemaVersion: 1,
        title: "With a test widget",
        datasets: {},
        variables: {},
        widgets: [
          {
            id: "one",
            type: "x-mixto-prueba-rota",
            typeVersion: 1,
            layout: { phone: box, tablet: box, desktop: box },
            options: {},
          },
        ],
      },
    });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.json.check.publishable, false);
    assert.deepEqual(
      created.json.check.problems.map((p) => p.reason),
      ["unknown_widget_type"],
    );
    const published = await post(
      `/pages/${created.json.page.id}/versions/${created.json.version.id}/publish`,
      {},
    );
    assert.equal(published.status, 400, published.text);
  });

  // Not a trace in the image: neither their components' mark, nor their type in the load map or
  // in the traces, nor their packages (ADR 0166). The app's folder is copied and checked here.
  it("the image carries no test widget", () => {
    const copy = mkdtempSync(join(tmpdir(), "mixto-img-app-"));
    const holder = `${appName}-copy`;
    try {
      docker(["create", "--name", holder, imageTag]);
      docker(["cp", `${holder}:/app`, copy]);
      const marks = testWidgetMarks(REPO);
      assert.ok(marks.includes(TEST_WIDGET_MARK));
      const { files, found } = findTestWidgets(join(copy, "app"), marks);
      assert.ok(files > 100, `the copy of the image has ${files} files`);
      assert.deepEqual(found, []);
    } finally {
      dockerQuiet(["rm", "-f", "-v", holder]);
      rmSync(copy, { recursive: true, force: true });
    }
  });

  /** What each case receives (see `packages/connector-postgres/imagen/caso.mjs`). */
  const ctx = {
    api: (path, options) => api(`/api/w/${WORKSPACE_SLUG}${path}`, options),
    get db() {
      return { host: "db", port: 5432, database: "mixto", user: "mixto", password: dbPassword };
    },
    psql: (sql) =>
      docker(
        ["exec", "-i", dbName, "psql", "-v", "ON_ERROR_STOP=1", "-U", "mixto", "-d", "mixto"],
        {
          input: sql,
        },
      ),
    fuenteUrl: (id) => `http://${MOCK_HOST}:${MOCK_PORT}/${id}`,
    /** The server that case `id` declared: its name on the network and how to run something inside. */
    servicio: (id) => {
      const service = services.find((item) => item.id === id);
      assert.ok(service, `the case "${id}" does not declare \`servicio\``);
      return {
        host: service.host,
        exec: (args, options) => docker(["exec", "-i", service.name, ...args], options),
      };
    },
  };

  for (const item of cases) {
    it(`${item.connectorId}: its case (${item.dir}/imagen)`, () => item.run(ctx));
  }
});

// Outside the image and without Docker: the message that names the connector without a case is seen even if
// the image cannot be built.
describe("image cases", () => {
  it("every installed connector brings its case", () => {
    if (casesError) throw casesError;
    assert.ok(cases.length > 0, "no installed connector was found");
  });
});
