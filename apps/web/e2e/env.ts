/**
 * Data of the walkthroughs' environment. Everything is made up and only serves these tests: the
 * databases create and drop themselves, and the keys open nothing outside them.
 *
 * There are six installations: the usual one, without email; a second one with email configured,
 * for the walkthrough of recovering the password by email; a third whose only connector is a fake
 * one (`conectores-de-prueba.ts`), to test the form with field classes the Postgres connector does
 * not use; a fourth that believes itself served over https, for the headers that only go with
 * https; a fifth with an identity provider, for the walkthrough of signing in with a provider; and a
 * sixth as the desktop app starts it, for signing in through the person's browser (ADR 0383).
 * With a test S3 service two more are added in serverless mode: one without https and another that
 * believes itself served over https. What changes between them is decided on starting, which is why
 * one alone is not enough.
 *
 * The ports are not written: each run takes its own on starting (`puertos.ts`).
 */
import { puertosDeLaCorrida } from "./puertos.ts";

const PUERTOS = await puertosDeLaCorrida([
  "flows",
  "correo",
  "conectores",
  "serverless",
  "https",
  "serverlessHttps",
  "proveedor",
  "escritorio",
  "arranque",
  "smtp",
  "oidc",
  "google",
  "imagenes",
]);

/**
 * The administration database of the walkthroughs. Those of the installations are created and dropped by its
 * name, and the schemas of the sources go right here. Its user does not have to be superuser, but does have
 * to be able to create databases and roles, be owner of this database, see the queries of other accounts and
 * grant `pg_read_server_files`: `permisos.ts` checks it before the first walkthrough and says what each thing
 * is for (ADR 0071).
 */
export const ADMIN_DATABASE_URL =
  process.env.FLOWS_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

/** Port where the walkthrough with email brings up its fake mail server. */
export const FLOWS_SMTP_PORT = PUERTOS.smtp;
export const FLOWS_MAIL_FROM = "avisos@ejemplo.test";
/**
 * Port of the fake identity provider the sign-in-with-provider walkthrough uses. The issuer is
 * named by its address and the sign-in screen by `localhost`: they are two origins.
 */
export const FLOWS_OIDC_PORT = PUERTOS.oidc;
export const FLOWS_OIDC_ISSUER = `http://127.0.0.1:${FLOWS_OIDC_PORT}`;
export const FLOWS_OIDC_AUTHORIZATION_HOST = "localhost";
export const FLOWS_OIDC_CLIENT_ID = "mixto-recorridos";
export const FLOWS_OIDC_CLIENT_SECRET = "recorridos-oidc-secreto-inventado-01";
/**
 * The fake Google (`google-de-prueba.ts`, ADR 0383). In the installation with an identity provider
 * its client is not in the variables: the walkthrough writes it in Settings. The desktop app brings
 * it.
 */
export const FLOWS_GOOGLE_PORT = PUERTOS.google;
export const FLOWS_GOOGLE_CLIENT_ID = "recorridos.apps.googleusercontent.com";
export const FLOWS_GOOGLE_CLIENT_SECRET = "recorridos-google-secreto-inventado-01";

/**
 * The foreign origin of the images (ADR 0212): the name the data writes and the port where the
 * walkthrough serves it on this machine. The name is from `.test`, which does not exist outside a
 * test: the browser could not get there even if it tried, and the walkthrough checks that it does
 * not try. Only the installation with `testImageOrigin` reaches it (`origen-de-imagenes.ts`).
 */
export const FLOWS_IMAGE_ORIGIN_HOST = "imagenes.otro-origen.test";
export const FLOWS_IMAGE_ORIGIN_PORT = PUERTOS.imagenes;

export interface FlowsInstance {
  port: number;
  /** Where the installation listens on this machine. */
  url: string;
  /**
   * The address it is configured with (`APP_URL`). It is `url`, except in the one that believes it
   * is https.
   */
  appUrl: string;
  databaseName: string;
  /** The numbered Redis database it uses when the walkthroughs run with that cache. */
  redisDatabase: number;
  /** Whether the installation has email configured. */
  mail: boolean;
  /** Whether the installation has an identity provider configured, and reaches the fake Google. */
  oidc: boolean;
  /** Whether it starts as the desktop app starts it, with its Google client; that Google is the fake. */
  desktop: boolean;
  /**
   * Whether it runs in serverless mode: files in an S3 service and nothing that runs after
   * responding.
   */
  serverless: boolean;
  /** Whether it starts with the fake connector instead of the installed ones. */
  testConnectors: boolean;
  /**
   * Whether its connections can reach the app database (`CONNECTOR_INSTALLATION_ALLOW=database`,
   * ADR 0121). The walkthroughs' sources live in the same Postgres as each installation's database
   * (`fuente.ts`): without this way out, the gateway rejects them as a service of the installation.
   * The other installations stay with the whole protection.
   */
  reachDatabase: boolean;
  /**
   * Whether it registers the test widgets (`ENABLE_TEST_WIDGETS=1`, ADR 0166). The viewer
   * walkthroughs use them; the other installations stay as from the factory, without them.
   */
  testWidgets: boolean;
  /**
   * Whether it starts with the test image network (`origen-de-imagenes.ts`, ADR 0212), which only
   * reaches the walkthroughs' foreign origin. The other installations keep the production network.
   */
  testImageOrigin: boolean;
}

function instance(
  port: number,
  databaseName: string,
  redisDatabase: number,
  options: {
    mail?: boolean;
    oidc?: boolean;
    desktop?: boolean;
    testConnectors?: boolean;
    serverless?: boolean;
    https?: boolean;
    reachDatabase?: boolean;
    testWidgets?: boolean;
    testImageOrigin?: boolean;
  } = {},
): FlowsInstance {
  const url = `http://localhost:${port}`;
  return {
    port,
    url,
    appUrl: options.https === true ? `https://localhost:${port}` : url,
    databaseName,
    redisDatabase,
    mail: options.mail === true,
    oidc: options.oidc === true,
    desktop: options.desktop === true,
    testConnectors: options.testConnectors === true,
    serverless: options.serverless === true,
    reachDatabase: options.reachDatabase === true,
    testWidgets: options.testWidgets === true,
    testImageOrigin: options.testImageOrigin === true,
  };
}

/**
 * The tests' S3 service, the same as `TEST_S3_*` (ADR 0012). Without it there is no serverless
 * installation: the walkthroughs that use it are skipped.
 */
export const FLOWS_S3 = process.env.TEST_S3_ENDPOINT
  ? {
      endpoint: process.env.TEST_S3_ENDPOINT,
      region: process.env.TEST_S3_REGION ?? "us-east-1",
      bucket: process.env.TEST_S3_BUCKET ?? "",
      accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? "",
    }
  : null;

const CACHE_DRIVERS = ["memory", "postgres", "redis"] as const;
type CacheDriver = (typeof CACHE_DRIVERS)[number];

/**
 * The cache adapter the walkthroughs run with (`FLOWS_CACHE_DRIVER`, ADR 0124 and 0132): the one
 * `scripts/e2e-by-combination.mjs` uses to measure each combination of mode and adapter. Without
 * the variable, Postgres, as always. A value that is not an adapter is rejected: falling back to
 * Postgres would give a green that says nothing about what was asked.
 */
function flowsCacheDriver(): CacheDriver {
  const wanted = process.env.FLOWS_CACHE_DRIVER;
  if (wanted === undefined || wanted === "") return "postgres";
  const found = CACHE_DRIVERS.find((driver) => driver === wanted);
  if (found === undefined)
    throw new Error(`FLOWS_CACHE_DRIVER=${wanted} no es un adaptador: ${CACHE_DRIVERS.join(", ")}`);
  return found;
}

/**
 * The cache of an installation. `memory` is not valid in serverless (the configuration rejects it:
 * each function would have its own), so there the combination does not exist and it stays on
 * Postgres. With Redis, each installation uses its own numbered database of `FLOWS_REDIS_URL` (1
 * for the first, 2 for the second...), so that two installations at once do not share keys.
 */
function cacheEnvironment(which: FlowsInstance): Record<string, string> {
  const driver = flowsCacheDriver();
  if (driver === "memory") return { CACHE_DRIVER: which.serverless ? "postgres" : "memory" };
  if (driver === "postgres") return { CACHE_DRIVER: "postgres" };
  const address = process.env.FLOWS_REDIS_URL;
  if (address === undefined || address === "")
    throw new Error("FLOWS_CACHE_DRIVER=redis pide FLOWS_REDIS_URL (el Redis de las pruebas)");
  const url = new URL(address);
  url.pathname = `/${which.redisDatabase}`;
  return { CACHE_DRIVER: "redis", REDIS_URL: url.toString() };
}

/**
 * What the installations' databases start with. Only the turn test (`src/e2e-turno.test.ts`)
 * changes it: the turn holds for the whole server, and with the real name the test would wait for
 * walkthroughs running on the same Postgres.
 */
const BASE = process.env.FLOWS_DATABASE_PREFIX || "mixto_flows";

export const FLOWS = instance(PUERTOS.flows, BASE, 1, {
  reachDatabase: true,
  testWidgets: true,
  testImageOrigin: true,
});
/**
 * The installation with email. Its connections do not reach the app database: the walkthrough of
 * the installation's services sees the rejection there, with the whole protection.
 */
export const FLOWS_WITH_MAIL = instance(PUERTOS.correo, `${BASE}_correo`, 2, { mail: true });
export const FLOWS_WITH_TEST_CONNECTORS = instance(PUERTOS.conectores, `${BASE}_conectores`, 3, {
  testConnectors: true,
});
/** The installation in serverless mode: it only exists if there is an S3 service. */
export const FLOWS_SERVERLESS = instance(PUERTOS.serverless, `${BASE}_serverless`, 4, {
  serverless: true,
  reachDatabase: true,
});
/**
 * An installation configured with an https address and served over http on this machine. It is how
 * the app runs in both modes: encryption is put by what is in front (Caddy or the platform) and the
 * app knows it goes over https by its `APP_URL`. Only direct requests are made to it, never with
 * the browser: a form sent from `http://` does not match its origin and is rejected.
 */
export const FLOWS_HTTPS = instance(PUERTOS.https, `${BASE}_https`, 5, { https: true });
/**
 * The serverless-mode one that believes itself served over https: it only exists if there is an S3
 * service.
 */
export const FLOWS_SERVERLESS_HTTPS = instance(
  PUERTOS.serverlessHttps,
  `${BASE}_serverless_https`,
  6,
  {
    serverless: true,
    https: true,
  },
);
/**
 * The installation with an identity provider configured, for the walkthrough of signing in with a
 * provider. The provider is the fake one, on `FLOWS_OIDC_PORT`.
 */
export const FLOWS_WITH_OIDC = instance(PUERTOS.proveedor, `${BASE}_oidc`, 7, { oidc: true });
/** The installation as the desktop app starts it: its own settings, with one window. */
export const FLOWS_DESKTOP = instance(PUERTOS.escritorio, `${BASE}_escritorio`, 9, {
  desktop: true,
});

/**
 * The serverless installation the migrations walkthrough starts by hand, over and over, and which
 * sometimes must not start (ADR 0065). Playwright does not bring it up: it has its own database.
 */
export const FLOWS_BOOT = instance(PUERTOS.arranque, `${BASE}_arranque`, 8, {
  serverless: true,
});

/** Seconds a request waits in the serverless installation: less than the long query. */
export const FLOWS_SERVERLESS_REQUEST_SECONDS = 3;

/** The secret the tasks entry point is called with in the walkthroughs. */
export const FLOWS_TICK_SECRET = "recorridos-tick-secreto-inventado-0123456789";

/**
 * The row ceiling of queries in the walkthroughs: small, to see it cut. The sample page fits: four
 * stores by twelve weeks are 48 rows (ADR 0311).
 */
export const FLOWS_QUERY_MAX_ROWS = 50;

export const FLOWS_PORT = FLOWS.port;
export const FLOWS_URL = FLOWS.url;

export function flowsDatabaseUrl(which: FlowsInstance = FLOWS): string {
  const url = new URL(ADMIN_DATABASE_URL);
  url.pathname = `/${which.databaseName}`;
  return url.toString();
}

/** Variables the app runs with during the walkthroughs. */
export function appEnvironment(
  filesDir: string,
  which: FlowsInstance = FLOWS,
): Record<string, string> {
  return {
    DATABASE_URL: flowsDatabaseUrl(which),
    APP_URL: which.appUrl,
    AUTH_SECRET: "recorridos-auth-secreto-inventado-0123456789",
    TICK_SECRET: FLOWS_TICK_SECRET,
    // Made-up 32-byte key in base64 (the text "mixto-llave-recorridos-000000001").
    MASTER_KEY: "recorridos:bWl4dG8tbGxhdmUtcmVjb3JyaWRvcy0wMDAwMDAwMDE=",
    ...(which.serverless && FLOWS_S3
      ? {
          // As on a function platform: without disk, with the files in an S3 service.
          RUN_MODE: "serverless",
          // Without the address header, serverless does not start (ADR 0133). A platform puts it on
          // every request; here nobody puts it, so each request arrives without an address and
          // counts on the shared key of those that bring none.
          CLIENT_IP_HEADER: "x-direccion-de-la-plataforma",
          ...cacheEnvironment(which),
          FILES_DRIVER: "s3",
          S3_ENDPOINT: FLOWS_S3.endpoint,
          S3_REGION: FLOWS_S3.region,
          S3_BUCKET: FLOWS_S3.bucket,
          S3_ACCESS_KEY_ID: FLOWS_S3.accessKeyId,
          S3_SECRET_ACCESS_KEY: FLOWS_S3.secretAccessKey,
          S3_URL_STYLE: "path",
          // The time of a request that waits for a response, short on purpose: the walkthrough's
          // long query has to last longer than this and finish all the same through the queue
          // (review).
          QUERY_TIMEOUT_SECONDS: String(FLOWS_SERVERLESS_REQUEST_SECONDS),
        }
      : {
          RUN_MODE: "server",
          ...cacheEnvironment(which),
          FILES_DRIVER: "disk",
          FILES_DIR: filesDir,
        }),
    LOG_LEVEL: "warn",
    QUERY_MAX_ROWS: String(FLOWS_QUERY_MAX_ROWS),
    ...(which.reachDatabase ? { CONNECTOR_INSTALLATION_ALLOW: "database" } : {}),
    ...(which.testWidgets ? { ENABLE_TEST_WIDGETS: "1" } : {}),
    ...(which.mail
      ? {
          // The fake server runs on this same machine and does not encrypt: only for the test.
          SMTP_HOST: "127.0.0.1",
          SMTP_PORT: String(FLOWS_SMTP_PORT),
          SMTP_SECURITY: "none",
          MAIL_FROM: FLOWS_MAIL_FROM,
        }
      : {}),
    ...(which.oidc
      ? {
          OIDC_ISSUER: FLOWS_OIDC_ISSUER,
          OIDC_CLIENT_ID: FLOWS_OIDC_CLIENT_ID,
          OIDC_CLIENT_SECRET: FLOWS_OIDC_CLIENT_SECRET,
        }
      : {}),
    ...(which.desktop
      ? {
          DESKTOP_APP: "1",
          GOOGLE_CLIENT_ID: FLOWS_GOOGLE_CLIENT_ID,
          GOOGLE_CLIENT_SECRET: FLOWS_GOOGLE_CLIENT_SECRET,
        }
      : {}),
  };
}
