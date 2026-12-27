/**
 * Datos del entorno de los recorridos. Todo es inventado y solo sirve para estas pruebas: las
 * bases se crean y se borran solas, y las llaves no abren nada fuera de ellas.
 *
 * Hay cinco instalaciones: la de siempre, sin correo; una segunda con correo configurado, para
 * el recorrido de recuperar la contraseña por correo; una tercera cuyo único conector es uno de
 * mentira (`conectores-de-prueba.ts`), para probar el formulario con clases de campo que el
 * conector de Postgres no usa; una cuarta que se cree servida por https, para las cabeceras
 * que solo van con https; y una quinta con un proveedor de identidad, para el recorrido de entrar
 * con proveedor. Con un servicio S3 de pruebas se suman dos en modo serverless: una sin
 * https y otra que se cree servida por https. Lo que cambia entre ellas se decide al arrancar, por
 * eso no alcanza con una sola.
 *
 * Los puertos no están escritos: cada corrida toma los suyos al arrancar (`puertos.ts`).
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
  "arranque",
  "smtp",
  "oidc",
  "imagenes",
]);

/**
 * La base de administración de los recorridos. Las de las instalaciones se crean y se borran con
 * su nombre, y aquí mismo van los esquemas de las fuentes. Su usuario no tiene que ser
 * superusuario, pero sí poder crear bases y roles, ser dueño de esta base, ver las consultas de
 * otras cuentas y dar `pg_read_server_files`: `permisos.ts` lo comprueba antes del primer recorrido y dice para qué es cada
 * cosa (ADR 0071).
 */
export const ADMIN_DATABASE_URL =
  process.env.FLOWS_ADMIN_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/postgres";

/** Puerto donde el recorrido con correo levanta su servidor de correo de mentira. */
export const FLOWS_SMTP_PORT = PUERTOS.smtp;
export const FLOWS_MAIL_FROM = "avisos@ejemplo.test";
/**
 * Puerto del proveedor de identidad de mentira que usa el recorrido de entrar con proveedor. El
 * emisor se nombra por su dirección y la pantalla de entrada por `localhost`: son dos orígenes.
 */
export const FLOWS_OIDC_PORT = PUERTOS.oidc;
export const FLOWS_OIDC_ISSUER = `http://127.0.0.1:${FLOWS_OIDC_PORT}`;
export const FLOWS_OIDC_AUTHORIZATION_HOST = "localhost";
export const FLOWS_OIDC_CLIENT_ID = "mixto-recorridos";
export const FLOWS_OIDC_CLIENT_SECRET = "recorridos-oidc-secreto-inventado-01";

/**
 * El origen ajeno de las imágenes (ADR 0212): el nombre que escriben los datos y el puerto donde
 * el recorrido lo sirve en este equipo. El nombre es de `.test`, que no existe fuera de una
 * prueba: el navegador no podría llegar aunque lo intentara, y el recorrido mira que no lo intente.
 * Solo la instalación con `testImageOrigin` lo alcanza (`origen-de-imagenes.ts`).
 */
export const FLOWS_IMAGE_ORIGIN_HOST = "imagenes.otro-origen.test";
export const FLOWS_IMAGE_ORIGIN_PORT = PUERTOS.imagenes;

export interface FlowsInstance {
  port: number;
  /** Donde escucha la instalación en este equipo. */
  url: string;
  /** La dirección con que se configura (`APP_URL`). Es `url`, salvo en la que se cree https. */
  appUrl: string;
  databaseName: string;
  /** La base numerada de Redis que usa cuando los recorridos corren con esa caché. */
  redisDatabase: number;
  /** Si la instalación tiene correo configurado. */
  mail: boolean;
  /** Si la instalación tiene un proveedor de identidad configurado. */
  oidc: boolean;
  /** Si corre en modo serverless: archivos en un servicio S3 y nada que corra tras responder. */
  serverless: boolean;
  /** Si arranca con el conector de mentira en lugar de los instalados. */
  testConnectors: boolean;
  /**
   * Si sus conexiones pueden llegar a la base de la app (`CONNECTOR_INSTALLATION_ALLOW=database`,
   * ADR 0121). Las fuentes de los recorridos viven en el mismo Postgres que la base de cada
   * instalación (`fuente.ts`): sin esta salida, la puerta las rechaza como un servicio de la
   * instalación. Las demás instalaciones quedan con la protección entera.
   */
  reachDatabase: boolean;
  /**
   * Si registra los widgets de prueba (`ENABLE_TEST_WIDGETS=1`, ADR 0166). Los usan los
   * recorridos del visor; las demás instalaciones quedan como de fábrica, sin ellos.
   */
  testWidgets: boolean;
  /**
   * Si arranca con la red de imágenes de prueba (`origen-de-imagenes.ts`, ADR 0212), que solo llega
   * al origen ajeno de los recorridos. Las demás instalaciones quedan con la red de producción.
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
    testConnectors: options.testConnectors === true,
    serverless: options.serverless === true,
    reachDatabase: options.reachDatabase === true,
    testWidgets: options.testWidgets === true,
    testImageOrigin: options.testImageOrigin === true,
  };
}

/**
 * El servicio S3 de las pruebas, el mismo de `TEST_S3_*` (ADR 0012). Sin él no hay instalación
 * serverless: los recorridos que la usan se saltan.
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
 * El adaptador de caché con que corren los recorridos (`FLOWS_CACHE_DRIVER`, ADR 0124 y 0132): el
 * que usa `scripts/recorridos-por-combinacion.mjs` para medir cada combinación de modo y
 * adaptador. Sin la variable, Postgres, como siempre. Un valor que no es un adaptador se rechaza:
 * caer en Postgres daría un verde que no dice nada de lo pedido.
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
 * La caché de una instalación. `memory` no es válido en serverless (la configuración lo rechaza:
 * cada función tendría la suya), así que ahí la combinación no existe y se queda en Postgres.
 * Con Redis, cada instalación usa su propia base numerada de `FLOWS_REDIS_URL` (la 1 para la
 * primera, la 2 para la segunda...), para que dos instalaciones a la vez no compartan llaves.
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
 * Con qué empiezan las bases de las instalaciones. Solo la cambia la prueba del turno
 * (`src/e2e-turno.test.ts`): el turno vale para todo el servidor, y con el nombre de verdad la
 * prueba esperaría a unos recorridos que corran sobre el mismo Postgres.
 */
const BASE = process.env.FLOWS_DATABASE_PREFIX || "mixto_flows";

export const FLOWS = instance(PUERTOS.flows, BASE, 1, {
  reachDatabase: true,
  testWidgets: true,
  testImageOrigin: true,
});
/**
 * La instalación con correo. Sus conexiones no llegan a la base de la app: el recorrido de los
 * servicios de la instalación ve ahí el rechazo, con la protección entera.
 */
export const FLOWS_WITH_MAIL = instance(PUERTOS.correo, `${BASE}_correo`, 2, { mail: true });
export const FLOWS_WITH_TEST_CONNECTORS = instance(PUERTOS.conectores, `${BASE}_conectores`, 3, {
  testConnectors: true,
});
/** La instalación en modo serverless: solo existe si hay servicio S3. */
export const FLOWS_SERVERLESS = instance(PUERTOS.serverless, `${BASE}_serverless`, 4, {
  serverless: true,
  reachDatabase: true,
});
/**
 * Una instalación configurada con una dirección https y servida por http en este equipo. Es como
 * corre la app en los dos modos: el cifrado lo pone lo que está delante (Caddy o la plataforma) y
 * la app sabe que va por https por su `APP_URL`. Solo se le hacen pedidos directos, nunca con el
 * navegador: un formulario mandado desde `http://` no calza con su origen y se rechaza.
 */
export const FLOWS_HTTPS = instance(PUERTOS.https, `${BASE}_https`, 5, { https: true });
/** La de modo serverless que se cree servida por https: solo existe si hay servicio S3. */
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
 * La instalación con un proveedor de identidad configurado, para el recorrido de entrar con
 * proveedor. El proveedor es el de mentira, en `FLOWS_OIDC_PORT`.
 */
export const FLOWS_WITH_OIDC = instance(PUERTOS.proveedor, `${BASE}_oidc`, 7, { oidc: true });

/**
 * La instalación serverless que el recorrido de las migraciones arranca a mano, una y otra vez, y
 * que a veces no debe arrancar (ADR 0065). No la levanta Playwright: tiene su propia base.
 */
export const FLOWS_BOOT = instance(PUERTOS.arranque, `${BASE}_arranque`, 8, {
  serverless: true,
});

/** Segundos que espera una petición en la instalación serverless: menos que la consulta larga. */
export const FLOWS_SERVERLESS_REQUEST_SECONDS = 3;

/** El secreto con que se llama al punto de entrada de tareas en los recorridos. */
export const FLOWS_TICK_SECRET = "recorridos-tick-secreto-inventado-0123456789";

/** El techo de filas de las consultas en los recorridos: chico, para verlo cortar. */
export const FLOWS_QUERY_MAX_ROWS = 20;

export const FLOWS_PORT = FLOWS.port;
export const FLOWS_URL = FLOWS.url;

export function flowsDatabaseUrl(which: FlowsInstance = FLOWS): string {
  const url = new URL(ADMIN_DATABASE_URL);
  url.pathname = `/${which.databaseName}`;
  return url.toString();
}

/** Variables con las que corre la app durante los recorridos. */
export function appEnvironment(
  filesDir: string,
  which: FlowsInstance = FLOWS,
): Record<string, string> {
  return {
    DATABASE_URL: flowsDatabaseUrl(which),
    APP_URL: which.appUrl,
    AUTH_SECRET: "recorridos-auth-secreto-inventado-0123456789",
    TICK_SECRET: FLOWS_TICK_SECRET,
    // Llave inventada de 32 bytes en base64 (el texto "mixto-llave-recorridos-000000001").
    MASTER_KEY: "recorridos:bWl4dG8tbGxhdmUtcmVjb3JyaWRvcy0wMDAwMDAwMDE=",
    ...(which.serverless && FLOWS_S3
      ? {
          // Como en una plataforma de funciones: sin disco, con los archivos en un servicio S3.
          RUN_MODE: "serverless",
          // Sin la cabecera de la dirección, serverless no arranca (ADR 0133). Una plataforma la
          // pone en cada petición; aquí nadie la pone, así que cada petición llega sin dirección y
          // cuenta en la llave compartida de las que no traen ninguna.
          CLIENT_IP_HEADER: "x-direccion-de-la-plataforma",
          ...cacheEnvironment(which),
          FILES_DRIVER: "s3",
          S3_ENDPOINT: FLOWS_S3.endpoint,
          S3_REGION: FLOWS_S3.region,
          S3_BUCKET: FLOWS_S3.bucket,
          S3_ACCESS_KEY_ID: FLOWS_S3.accessKeyId,
          S3_SECRET_ACCESS_KEY: FLOWS_S3.secretAccessKey,
          S3_URL_STYLE: "path",
          // El tiempo de una petición que espera respuesta, corto a propósito: la consulta larga
          // del recorrido tiene que durar más que esto y terminar igual por la cola (revisión).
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
          // El servidor de mentira corre en este mismo equipo y no cifra: solo para la prueba.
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
  };
}
