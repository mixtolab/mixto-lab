// Prueba de extremo a extremo de la imagen del modo servidor (`deploy/server/Dockerfile`):
// construye la imagen real, aplica sus migraciones contra un Postgres temporal, levanta el
// servidor autónomo y le corre a cada conector instalado su caso dentro de la imagen.
//
// Los casos no viven aquí: cada conector trae el suyo en `packages/connector-<id>/imagen/caso.mjs`
// y esta prueba los descubre como el registro de la app (`scripts/imagen-casos.mjs`, ADR 0087).
// Sumar un conector no obliga a tocar este archivo ni nada de `deploy/`; un conector instalado
// sin caso la hace fallar y nombra al conector. Cuándo corre en el CI y en el control local lo
// decide `scripts/imagen-afectada.mjs`.
//
// Cómo se corre:
//   node --test deploy/server/image-connectors.test.mjs
//
// Variables opcionales:
//   NODE_IMAGE         imagen base de Node (por defecto la declarada en el Dockerfile)
//   POSTGRES_IMAGE     imagen de Postgres para la prueba (por defecto postgres:16)
//   SERVER_DOCKERFILE  ruta al Dockerfile a probar (por defecto deploy/server/Dockerfile)
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { compareWithImage, loadCases } from "../../scripts/imagen-casos.mjs";
import { pedir } from "../../scripts/imagen-pedidos.mjs";
import {
  findTestWidgets,
  TEST_WIDGET_MARK,
  testWidgetMarks,
} from "../../scripts/widgets-de-prueba-en-armado.mjs";

const REPO = join(import.meta.dirname, "..", "..");
const readEnv = (name) => process.env[name];
const DOCKERFILE = resolve(REPO, readEnv("SERVER_DOCKERFILE") ?? "deploy/server/Dockerfile");
const POSTGRES_IMAGE = readEnv("POSTGRES_IMAGE") ?? "postgres:16";
const WORKSPACE_SLUG = "prueba-imagen";
const MOCK_HOST = "mock-sources";
const MOCK_PORT = 8080;
// Cuánto se espera a que un servidor de un caso termine de prepararse. Solo es una red contra un
// cuelgue: la primera vez hay que bajar su imagen y crear su base.
const SERVICE_TIMEOUT_MS = 300_000;

// Los casos de los conectores instalados. Si falta uno, el error nombra al conector: se guarda
// para que lo diga una prueba y no se pierda en la carga del archivo.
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
      `docker ${args.join(" ")} falló (código ${result.status}):\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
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
    `Tiempo agotado esperando ${description}${lastError ? `: ${lastError.message}` : ""}`,
  );
}

/** Firma el valor de la cookie de sesión con el mismo esquema HMAC-SHA256 que better-auth. */
function signedSessionCookie(token, secret) {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `mixto.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
}

/**
 * Servidor HTTP mínimo para las fuentes que no corren localmente. Corre dentro de un contenedor de
 * Node en la misma red Docker que la app. No sabe de ningún conector: cada uno trae su fuente
 * simulada (`imagen/fuente-simulada.mjs`, un módulo suelto cuyo `default` atiende peticiones) y la
 * prueba se las pasa en `FUENTES` como `{ id: módulo en base64 }`. La del conector `<id>` atiende
 * bajo `/<id>/`.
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
    const peticion = {
      path: "/" + rest.join("/"),
      search: url.search,
      method: req.method,
      headers: req.headers,
      readJson,
      sendJson,
    };
    try {
      if (await handler(req, res, peticion)) return;
    } catch (error) {
      return sendJson(res, 500, { error: "fuente_simulada", message: String(error) });
    }
  }
  return sendJson(res, 404, { error: "not_found", path: url.pathname });
});

server.listen(${MOCK_PORT}, "0.0.0.0");
`;

describe("imagen del modo servidor: conectores instalados", { timeout: 900_000 }, () => {
  const suffix = randomBytes(4).toString("hex");
  const imageTag = `mixto-img-test:${suffix}`;
  const networkName = `mixto-img-net-${suffix}`;
  const dbName = `mixto-img-db-${suffix}`;
  const mockName = `mixto-img-mock-${suffix}`;
  const appName = `mixto-img-app-${suffix}`;
  // Los servidores que los casos declaran (`servicio`): un contenedor por conector, en la red.
  const services = cases
    .filter((item) => item.servicio !== null)
    .map((item) => ({
      id: item.connectorId,
      name: `mixto-img-${item.connectorId}-${suffix}`,
      host: `fuente-${item.connectorId}`,
      ...item.servicio,
    }));
  const dbPassword = randomBytes(16).toString("hex");
  const authSecret = randomBytes(48).toString("base64");
  const tickSecret = randomBytes(48).toString("base64");
  const masterKey = `k1:${randomBytes(32).toString("base64")}`;
  const sessionToken = randomBytes(32).toString("hex");
  const cookie = signedSessionCookie(sessionToken, authSecret);

  let baseUrl = "";
  let installedIds = [];

  // Cada pedido por una conexión nueva: una guardada puede estar cerrada por la app (ver
  // `scripts/imagen-pedidos.mjs`).
  const api = (path, options = {}) =>
    pedir(`${baseUrl}${path}`, { ...options, headers: { cookie, ...(options.headers ?? {}) } });

  before(async () => {
    // Sin el caso de cada conector no hay nada que correr: falla antes de construir la imagen.
    if (casesError) throw casesError;

    // Comprobar que Docker responde antes de empezar.
    execFileSync("docker", ["info"], { stdio: "ignore" });

    // 1. Construir la imagen real del modo servidor.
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

    // 2. Red efímera para la base, las fuentes simuladas y la app.
    docker(["network", "create", networkName]);

    // Los servidores de los casos se lanzan ya, para que se preparen mientras sigue lo demás.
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

    // 3. Postgres temporal.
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

    // Listo por TCP, como lo alcanzan las migraciones y la app. Mientras la imagen de Postgres
    // inicia la base corre un servidor temporal que solo escucha en el socket local: `pg_isready`
    // sin `-h` ya contesta que sí y después ese servidor se apaga para dar paso al de verdad. Con
    // carga, las migraciones caían en ese hueco con ECONNREFUSED.
    await waitFor("Postgres listo", () => {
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

    // 4. Aplicar migraciones usando el propio paquete `ops/migrate.mjs` de la imagen.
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

    // La imagen trae lo que `install.sh` corre antes de actualizar.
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
      "APP_URL=https://bi.ejemplo.test",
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

    // 5. Sembrar persona propietaria, espacio y sesión. Los datos de cada fuente los siembra su caso.
    const userId = randomUUID();
    const workspaceId = randomUUID();
    const memberId = randomUUID();
    const sessionId = randomUUID();
    const seedSql = `
      INSERT INTO "user" (id, name, email, email_verified)
      VALUES ('${userId}', 'Ana Prueba', 'ana@ejemplo.test', true);
      INSERT INTO workspace (id, slug, name, timezone, locale, currency, week_start)
      VALUES ('${workspaceId}', '${WORKSPACE_SLUG}', 'Espacio prueba', 'UTC', 'es', 'XXX', 1);
      INSERT INTO member (id, workspace_id, user_id, role)
      VALUES ('${memberId}', '${workspaceId}', '${userId}', 'owner');
      INSERT INTO session (id, user_id, token, expires_at)
      VALUES ('${sessionId}', '${userId}', '${sessionToken}', now() + interval '1 day');
    `;
    docker(["exec", "-i", dbName, "psql", "-v", "ON_ERROR_STOP=1", "-U", "mixto", "-d", "mixto"], {
      input: seedSql,
    });

    // 6. Fuentes simuladas de los conectores que traen la suya en la misma red Docker .
    // Se usa la misma imagen recién construida para no depender de bajar otra imagen de Node.
    const fuentes = Object.fromEntries(
      cases
        .filter((item) => item.fuente !== null)
        .map((item) => [item.connectorId, readFileSync(item.fuente).toString("base64")]),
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
      `FUENTES=${JSON.stringify(fuentes)}`,
      imageTag,
      "node",
      "--input-type=module",
      "-e",
      MOCK_SOURCES_SCRIPT,
    ]);

    await waitFor("fuentes simuladas listas", () => {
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
        `el servidor de ${service.id} listo`,
        () => spawnSync("docker", ["exec", service.name, ...service.listo]).status === 0,
        SERVICE_TIMEOUT_MS,
      );
    }

    // 7. Arrancar la app desde la imagen construida en un puerto libre de localhost.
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
      // El caso de Postgres lee de la misma base que la app (`db:5432`): es el caso de quien tiene
      // sus datos en el mismo servidor, y su salida es abrir solo la base (ADR 0121).
      "-e",
      "CONNECTOR_INSTALLATION_ALLOW=database",
      // Con la variable de ejecución encendida: la imagen se arma sin los widgets de prueba, así que
      // no tiene qué registrar (ADR 0166).
      "-e",
      "ENABLE_TEST_WIDGETS=1",
      imageTag,
    ]);

    const mapped = docker(["port", appName, "3000/tcp"]).trim().split("\n")[0]?.trim() ?? "";
    assert.ok(mapped.includes(":"), `no se pudo leer el puerto publicado: "${mapped}"`);
    baseUrl = `http://${mapped}`;

    try {
      await waitFor("app saludable (/api/health)", async () => {
        const health = await pedir(`${baseUrl}/api/health`);
        return health.status >= 200 && health.status < 300 && health.json?.status === "ok";
      });
    } catch (error) {
      const logs = spawnSync("docker", ["logs", "--tail", "80", appName], { encoding: "utf8" });
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n--- logs app ---\n${logs.stdout ?? ""}${logs.stderr ?? ""}`,
      );
    }

    // Comprobar qué conectores anuncia la imagen en ejecución.
    const listed = await api(`/api/w/${WORKSPACE_SLUG}/connectors`);
    assert.equal(listed.status, 200, `GET connectors falló: ${listed.text}`);
    installedIds = listed.json.connectors.map((c) => c.id).sort();
  });

  after(() => {
    // `-v`: con sus volúmenes anónimos, que la imagen de un servidor de base suele declarar.
    dockerQuiet(["rm", "-f", "-v", appName, mockName, dbName, ...services.map((s) => s.name)]);
    dockerQuiet(["network", "rm", networkName]);
    dockerQuiet(["rmi", "-f", imageTag]);
  });

  it("cubre todos los conectores instalados en la imagen", () => {
    assert.ok(installedIds.length > 0, "la imagen no expuso ningún conector instalado");
    assert.deepEqual(compareWithImage(cases, installedIds), []);
  });

  // La imagen se arma sin `MIXTO_BUILD_TEST_WIDGETS`: su código no está, y por eso ni con
  // `ENABLE_TEST_WIDGETS=1`, con que arranca aquí la app, esos tipos existen (ADR 0166).
  it("ni con ENABLE_TEST_WIDGETS=1, un widget de prueba se publica", async () => {
    const box = { x: 0, y: 0, w: 12, h: 2 };
    const post = (path, body) =>
      api(`/api/w/${WORKSPACE_SLUG}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://127.0.0.1:3000" },
        body: JSON.stringify(body),
      });
    const created = await post("/pages", {
      name: "Con un widget de prueba",
      slug: "con-widget-de-prueba",
      document: {
        schemaVersion: 1,
        title: "Con un widget de prueba",
        datasets: {},
        variables: {},
        widgets: [
          {
            id: "uno",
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

  // Ni un rastro en la imagen: ni la marca de sus componentes, ni su tipo en el mapa de cargas ni
  // en las trazas, ni sus paquetes (ADR 0166). Se copia la carpeta de la app y se revisa aquí.
  it("la imagen no trae ningún widget de prueba", () => {
    const copy = mkdtempSync(join(tmpdir(), "mixto-img-app-"));
    const holder = `${appName}-copia`;
    try {
      docker(["create", "--name", holder, imageTag]);
      docker(["cp", `${holder}:/app`, copy]);
      const marks = testWidgetMarks(REPO);
      assert.ok(marks.includes(TEST_WIDGET_MARK));
      const { files, found } = findTestWidgets(join(copy, "app"), marks);
      assert.ok(files > 100, `la copia de la imagen tiene ${files} archivos`);
      assert.deepEqual(found, []);
    } finally {
      dockerQuiet(["rm", "-f", "-v", holder]);
      rmSync(copy, { recursive: true, force: true });
    }
  });

  /** Lo que recibe cada caso (ver `packages/connector-postgres/imagen/caso.mjs`). */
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
    /** El servidor que declaró el caso `id`: su nombre en la red y cómo correr algo dentro. */
    servicio: (id) => {
      const service = services.find((item) => item.id === id);
      assert.ok(service, `el caso "${id}" no declara \`servicio\``);
      return {
        host: service.host,
        exec: (args, options) => docker(["exec", "-i", service.name, ...args], options),
      };
    },
  };

  for (const item of cases) {
    it(`${item.connectorId}: su caso (${item.dir}/imagen)`, () => item.run(ctx));
  }
});

// Fuera de la imagen y sin Docker: el mensaje que nombra al conector sin caso se ve aunque la
// imagen no se pueda construir.
describe("casos de la imagen", () => {
  it("cada conector instalado trae su caso", () => {
    if (casesError) throw casesError;
    assert.ok(cases.length > 0, "no se encontró ningún conector instalado");
  });
});
