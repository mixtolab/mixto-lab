// Before running anything, the gate checks that each required service is in the run's list and that
// it answers (ADR 0119). A service that is down is reported in seconds; without this, a suite
// retries its connection until its deadline runs out and the run sits waiting.
import { connect } from "node:net";

/**
 * The services every run of the gate has to require, and their variables. A new one is added in the
 * same PR to `KNOWN_TEST_SERVICES`, `ci.yml` and `turbo.json`: `test-services.test.mjs` fails if it
 * is missing from any of them.
 */
export const SERVICIOS = {
  postgres: ["TEST_DATABASE_URL"],
  redis: ["TEST_REDIS_URL"],
  s3: [
    "TEST_S3_ENDPOINT",
    "TEST_S3_REGION",
    "TEST_S3_BUCKET",
    "TEST_S3_ACCESS_KEY_ID",
    "TEST_S3_SECRET_ACCESS_KEY",
  ],
  pg17: ["TEST_PG17_URL"],
  mysql: ["TEST_MYSQL_URL"],
  mariadb: ["TEST_MARIADB_URL"],
  sqlserver: ["TEST_SQLSERVER_URL"],
  mongodb: ["TEST_MONGODB_URL"],
};

/**
 * Whether the services have to answer when the parts of a run are joined (ADR 0316). Joining runs no
 * test. `ci.yml` reads this line, as it is written, from the gate in main: with it, that job does not
 * start them.
 */
export const JOINING_NEEDS_SERVICES = false;

/** The port of an address that does not state it, depending on what it starts with. */
const DEFAULT_PORTS = {
  "postgres:": 5432,
  "postgresql:": 5432,
  "redis:": 6379,
  "rediss:": 6379,
  "mysql:": 3306,
  "sqlserver:": 1433,
  "mongodb:": 27017,
};

export const LIST_VARIABLE = "MIXTO_TEST_REQUIRE_SERVICES";

/** Which services the run's list names. */
export function requiredList(env) {
  return new Set(
    (env[LIST_VARIABLE] ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
  );
}

function tcp(host, port, send, timeoutMs) {
  return new Promise((resolve) => {
    const socket = connect({ host, port: port });
    let payload = "";
    const finish = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => finish({ ok: false, reason: "did not answer in time" }));
    socket.on("error", (error) => finish({ ok: false, reason: error.message }));
    socket.on("connect", () => {
      if (send === null) finish({ ok: true, payload: "" });
      else socket.write(send);
    });
    socket.on("data", (chunk) => {
      payload += chunk.toString("utf8");
      finish({ ok: true, payload });
    });
  });
}

/**
 * Where to call to know whether a service is there. With no port written, its protocol's one is
 * used; if it is not known, it throws: trying another port would report that a service nobody
 * started is answering.
 */
export function address(value) {
  const url = new URL(value);
  const port = url.port === "" ? DEFAULT_PORTS[url.protocol] : Number(url.port);
  if (port === undefined) {
    throw new Error(
      `the address does not state the port and there is no knowing which one ${url.protocol}// uses`,
    );
  }
  return { host: url.hostname, port };
}

/** The reasons why the run cannot start. Empty if all is well. */
export async function checkServices(env, { timeoutMs = 4000, only = null } = {}) {
  const errors = [];
  const required = requiredList(env);
  for (const name of only === null ? Object.keys(SERVICIOS) : []) {
    if (!required.has(name)) {
      errors.push(
        `${LIST_VARIABLE} does not require ${name}: a run of the gate has to require ` +
          `${Object.keys(SERVICIOS).join(", ")}`,
      );
    }
  }
  for (const name of required) {
    if (!(name in SERVICIOS))
      errors.push(`${LIST_VARIABLE} names a service that does not exist: ${name}`);
  }
  for (const [name, variables] of Object.entries(SERVICIOS)) {
    if (only !== null && !only.has(name)) continue;
    const missingOnes = variables.filter((variable) => (env[variable] ?? "").trim() === "");
    if (missingOnes.length > 0) {
      errors.push(`Service ${name} is missing ${missingOnes.join(", ")}`);
      continue;
    }
    let result;
    try {
      if (name === "s3") {
        const answer = await fetch(env.TEST_S3_ENDPOINT, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        result = answer.status > 0 ? { ok: true } : { ok: false, reason: "no answer" };
      } else {
        const variable = variables[0];
        const { host, port } = address(env[variable]);
        result =
          name === "redis"
            ? await tcp(host, port, "PING\r\n", timeoutMs)
            : await tcp(host, port, null, timeoutMs);
        if (result.ok && name === "redis" && !result.payload.startsWith("+PONG")) {
          // A Redis with a password answers -NOAUTH: it answers, and that is enough to know it is there.
          result = result.payload.startsWith("-")
            ? { ok: true }
            : { ok: false, reason: "does not speak Redis" };
        }
      }
    } catch (error) {
      result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) errors.push(`Service ${name} does not answer: ${result.reason}`);
  }
  return errors;
}
