/**
 * Configuración de la instalación, validada al arrancar. Si falta una variable o tiene un valor
 * inválido, la app no arranca y el error nombra cada variable con problema.
 *
 * Nada aquí nombra una plataforma: la instalación elige modo y adaptadores por variables.
 */
import { z } from "zod";
import { AGENT_OUTPUT_LEVELS } from "./agent-output";
import { AppError } from "./errors";
import {
  INSTALLATION_ALLOWABLE,
  type InstallationAllowable,
  readInstallationService,
} from "./installation-services";
import { LOG_LEVELS } from "./log";
import {
  allowsPlaintext,
  isAddressOrRange,
  isOwnMachineHost,
  isServerName,
  normalizeHost,
} from "./plaintext-hosts";
import { readRedisUrl } from "./redis-url";
import { readSecretKeyring } from "./secrets";
import { SIZE_NAMES } from "./size-targets";

/**
 * Lo que declara que una variable guarda un secreto: una llave, una contraseña, o una dirección
 * con la clave dentro. Es la única declaración (ADR 0113): `SECRET_VARIABLES` sale de ella y
 * el inventario de llaves (`docs/seguridad/inventario-de-llaves.md`) se comprueba contra ella. No
 * cambia cómo se lee ni cómo se valida la variable; solo la nombra. Toda variable secreta nueva
 * se marca con `markSecret`, `secret` u `optionalSecret`.
 */
const SECRET_MARK = { secret: true } as const;
export const markSecret = <T extends z.ZodType>(schema: T): T => schema.meta(SECRET_MARK);

/**
 * Si el esquema lleva la marca, él mismo o lo que envuelve. Zod guarda la marca en el esquema
 * exacto que la recibió: `.refine` y `.min` la conservan, pero `.transform`, `.optional`,
 * `.default` y `.partial()` devuelven otro esquema que envuelve al marcado y ya no la muestra. Por
 * eso se busca también adentro, y da lo mismo en qué orden se encadene la marca.
 */
function carriesSecretMark(schema: z.ZodType): boolean {
  if (schema.meta()?.secret === true) return true;
  // Lo envuelto: `innerType` (optional, default, nullable…) y los dos lados de un `pipe`, que es
  // como zod arma un `.transform`.
  for (const part of ["innerType", "in", "out"]) {
    const inner: unknown = Reflect.get(schema.def, part);
    if (inner instanceof z.ZodType && carriesSecretMark(inner)) return true;
  }
  return false;
}

/** Las variables de un esquema que llevan la marca de secreto, en el orden en que se declaran. */
export function secretVariablesOf(schema: z.ZodObject): readonly string[] {
  return Object.freeze(
    Object.entries(schema.shape)
      .filter(([, variable]) => carriesSecretMark(variable))
      .map(([name]) => name),
  );
}

const secret = (min: number) =>
  markSecret(z.string().min(min, `must be at least ${min} characters`));

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? undefined : v));

const optionalSecret = markSecret(optionalString);

const ipOrRange = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

const splitList = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");

const isAddressList = (items: readonly string[]) =>
  items.every((item) => ipOrRange.safeParse(item).success);

/** Lista separada por comas de direcciones o rangos (`10.0.0.0/8`). Vacía si no viene. */
const addressList = optionalString
  .transform(splitList)
  .refine(
    isAddressList,
    "must be a comma-separated list of IP addresses or ranges like 10.0.0.0/8",
  );

/** `allow`, `deny` o una lista de direcciones o rangos. Sin valor, `allow`. */
const networkRule = optionalString
  .transform((v): "allow" | "deny" | string[] => {
    const word = (v ?? "allow").trim().toLowerCase();
    return word === "allow" || word === "deny" ? word : splitList(v);
  })
  .refine(
    (rule) => typeof rule === "string" || (rule.length > 0 && isAddressList(rule)),
    "must be allow, deny, or a comma-separated list of IP addresses or ranges like 10.0.0.0/8",
  );

/**
 * Valores de fábrica de las sesiones (ADR 0112). Viven aquí, solos, porque los usan la regla de
 * abajo y quien arma la autenticación sin pasar por `loadConfig` (las pruebas): así hay un solo
 * valor de fábrica.
 * - La vida máxima: 30 días desde que la sesión se abrió, aunque se use a diario.
 * - El tope: diez sesiones abiertas por cuenta; al abrir una más se cierra la usada hace más tiempo.
 */
export const SESSION_MAX_AGE_HOURS_DEFAULT = 720;
export const SESSION_MAX_PER_ACCOUNT_DEFAULT = 10;
/** La vida máxima más larga que se puede configurar: un año. */
export const SESSION_MAX_AGE_HOURS_LIMIT = 8760;

/**
 * No es configuración: el vencimiento con que nace toda sesión (ADR 0112), en milisegundos desde
 * 1970. Ya pasó, así que la sesión no abre nada hasta que la app la deja vigente, un instante
 * después de escribirla. Está aquí, junto a los valores de las sesiones, porque lo usan la app y la
 * limpieza de la plataforma, que no borra una pendiente mientras pueda servir.
 */
export const SESSION_PENDING_EXPIRES_AT_MS = 0;

/** Nombre o dirección del servidor de correo, sin protocolo, puerto ni ruta. */
function isMailHost(value: string): boolean {
  if (z.ipv4().safeParse(value).success || z.ipv6().safeParse(value).success) return true;
  return isServerName(value);
}

/**
 * Con quién se acepta hablar sin cifrar, además de la propia máquina (ADR 0120): una lista
 * separada por comas de nombres de servidor y de IP o rangos (`10.0.0.0/8`). Vacía, solo la propia
 * máquina. Los nombres se guardan en minúsculas. Un nombre no se resuelve nunca: calza por su
 * texto (ver `allowsPlaintext`).
 */
const plaintextNetworks = optionalString
  .transform((v) => splitList(v).map((item) => item.toLowerCase()))
  .refine(
    (items) => items.every((item) => isAddressOrRange(item) || isServerName(item)),
    "must be a comma-separated list of server names or IP addresses or ranges like 10.0.0.0/8",
  );

/**
 * Servicios de la propia instalación que las conexiones no alcanzan nunca, además de los que salen
 * de esta configuración (ADR 0121): nombres o IP, con o sin puerto, separados por comas. La
 * forma de cada uno la lee `readInstallationService`, la misma que usa la puerta a la red.
 */
const installationServices = optionalString
  .transform((v) => splitList(v).map((item) => item.toLowerCase()))
  .refine(
    (items) => items.every((item) => readInstallationService(item) !== undefined),
    "must be a comma-separated list of server names or IP addresses, each with an optional port, like proxy, proxy:8080, 10.0.0.5:5432 or [fd00::5]:8080",
  );

/** Servicios de la instalación que las conexiones sí alcanzan (ADR 0121). Vacío: ninguno. */
const isAllowable = (item: string): item is InstallationAllowable =>
  INSTALLATION_ALLOWABLE.some((one) => one === item);
const installationAllow = optionalString
  .transform((v) => splitList(v).map((item) => item.toLowerCase()))
  .refine(
    (items) => items.every(isAllowable),
    `must be a comma-separated list of ${INSTALLATION_ALLOWABLE.join(", ")}`,
  )
  .transform((items) => items.filter(isAllowable));

/** Cómo viaja el correo hasta el servidor: cifrado desde el inicio, cifrado al saludar o en claro. */
export const SMTP_SECURITY_MODES = ["starttls", "tls", "none"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY_MODES)[number];

/**
 * La dirección del proveedor de identidad. Por ahí viajan el secreto del cliente y la
 * identidad de quien entra: tiene que ser https. Solo se acepta http en la propia máquina,
 * para probar.
 */
function isIssuerUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    return false;
  }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && isOwnMachineHost(url.hostname);
}

/** Hasta cuántos megabytes se pueden contar en bytes sin perder ninguno. */
const MB_EXACT = Math.floor(Number.MAX_SAFE_INTEGER / 1024 ** 2);

const base = z.object({
  // La dirección lleva la contraseña del usuario de la app dentro.
  DATABASE_URL: markSecret(
    z
      .string()
      .url("must be a URL")
      .refine((v) => /^postgres(ql)?:\/\//.test(v), "must start with postgres:// or postgresql://"),
  ),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(500).default(10),
  // Plazos del pool de la base (ADR 0088), en segundos. Pedir una conexión: tomar una libre o abrir
  // una nueva; pasado el plazo, la petición falla en vez de esperar. Cada consulta de la app a su
  // base: al vencer, falla y su conexión se cierra. Lo largo (las cargas del almacén, las tareas
  // de la cola) tiene su propio plazo por consulta; las migraciones no tienen. Y cuánto sin tráfico
  // antes de que cada conexión mande su primera señal de vida.
  DATABASE_CONNECT_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(10),
  DATABASE_QUERY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
  DATABASE_LONG_QUERY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  DATABASE_KEEPALIVE_SECONDS: z.coerce.number().int().min(1).max(7200).default(30),
  APP_URL: z
    .string()
    .url("must be a URL")
    .refine((v) => /^https?:\/\//i.test(v), "must start with http:// or https://"),
  // El puerto en que escucha la app. Lo lee el servidor de Next (la salida standalone), con 3000
  // por defecto como él; aquí se valida y lo usa la regla de los conectores, que no los deja
  // llegar a la propia app por ese puerto (ADR 0121).
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  AUTH_SECRET: secret(32),
  TICK_SECRET: secret(32),
  // Llave maestra que cifra los secretos guardados, como `identificador:base64 de 32 bytes`.
  // Su forma se revisa más abajo, junto con las llaves que solo abren.
  MASTER_KEY: markSecret(z.string()),
  // Otras llaves que solo abren lo ya guardado, separadas por comas. Sirven mientras se rota.
  MASTER_KEY_READ_ONLY: optionalSecret,
  // De dónde sale la dirección de quien pide. Sin esto no se confía en ninguna cabecera, porque
  // cualquiera puede escribirla: solo vale si un intermediario propio la pone.
  CLIENT_IP_HEADER: optionalString
    .transform((v) => v?.trim().toLowerCase())
    .refine((v) => v === undefined || /^[a-z0-9-]+$/.test(v), "must be a header name"),
  TRUSTED_PROXIES: addressList,
  // Límite de peticiones (ADR 0125). Son topes por ventana; las ventanas son fijas (quince
  // minutos las vueltas del proveedor, una hora las pruebas de conexión). Siempre corren: no hay un
  // valor que los apague. Cada tope compartido tiene que ser mayor que lo que una sola persona
  // puede gastar de él, o la app no arranca. Dónde se cuenta y por qué cada llave: el ADR 0125.
  // Vuelta del proveedor de identidad: cuántas veces sirve una misma cookie de flujo; cuántas
  // vueltas que no terminaron en entrada acepta una dirección de origen (solo con
  // CLIENT_IP_HEADER) y cuántas todas juntas.
  OIDC_CALLBACK_MAX_PER_FLOW: z.coerce.number().int().min(1).max(20).default(3),
  OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS: z.coerce.number().int().min(1).max(10_000).default(20),
  OIDC_CALLBACK_MAX_FAILURES: z.coerce.number().int().min(1).max(100_000).default(200),
  // Inicio de la entrada con el proveedor (ADR 0133): cuántos inicios que no terminaron
  // en entrada acepta una dirección de origen cada quince minutos (un inicio que termina en entrada
  // se descuenta), y cuántos segundos se guarda un fallo al leer la descripción del proveedor antes
  // de volver a preguntarle.
  OIDC_START_MAX_PER_ADDRESS: z.coerce.number().int().min(1).max(10_000).default(30),
  OIDC_DISCOVERY_RETRY_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
  // Pruebas de conexión por hora. Toda prueba de una persona, guardada o borrador; las suyas a una
  // misma conexión guardada y las de todos a esa conexión; sus borradores y los de todo un espacio.
  // Con varios topes sobre lo mismo manda el menor.
  CONNECTION_TEST_MAX_PER_PERSON: z.coerce.number().int().min(1).max(10_000).default(60),
  CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION: z.coerce
    .number()
    .int()
    .min(1)
    .max(10_000)
    .default(20),
  CONNECTION_TEST_MAX_PER_CONNECTION: z.coerce.number().int().min(1).max(10_000).default(60),
  CONNECTION_DRAFT_MAX_PER_PERSON: z.coerce.number().int().min(1).max(10_000).default(30),
  CONNECTION_DRAFT_MAX_PER_WORKSPACE: z.coerce.number().int().min(1).max(10_000).default(90),
  // Sesiones (ADR 0112). La vida máxima, en horas desde que la sesión se abrió: pasada, no vale
  // aunque se haya usado ayer, y hay que volver a entrar. Y cuántas sesiones abiertas puede tener
  // una cuenta a la vez: al abrir una más, se cierra la usada hace más tiempo.
  SESSION_MAX_AGE_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(SESSION_MAX_AGE_HOURS_LIMIT)
    .default(SESSION_MAX_AGE_HOURS_DEFAULT),
  SESSION_MAX_PER_ACCOUNT: z.coerce
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(SESSION_MAX_PER_ACCOUNT_DEFAULT),
  // Entrada con un proveedor de identidad (OIDC). Opcional: se configura entera o no se
  // configura. La dirección a registrar en el proveedor es APP_URL + /api/auth/oidc/callback.
  OIDC_ISSUER: optionalString.refine(
    (v) => v === undefined || isIssuerUrl(v),
    "must be an https:// URL without query or fragment (http:// only for localhost)",
  ),
  OIDC_CLIENT_ID: optionalString,
  OIDC_CLIENT_SECRET: optionalSecret,
  // Nombre que se muestra en el botón de entrada. Sin él, el botón lleva un texto genérico.
  OIDC_NAME: optionalString
    .transform((v) => v?.trim())
    .refine((v) => v === undefined || v.length <= 60, "must be at most 60 characters"),
  OIDC_SCOPES: optionalString
    .transform((v) => (v ?? "openid email profile").trim().split(/\s+/).join(" "))
    .refine(
      (v) => v.split(" ").every((scope) => /^[\x21\x23-\x5B\x5D-\x7E]+$/.test(scope)),
      "must be a space-separated list of scopes",
    )
    .refine((v) => v.split(" ").includes("openid"), "must include openid"),
  // Envío de correo por SMTP. Opcional: se configura con SMTP_HOST y MAIL_FROM, o no se
  // configura. Sin correo, la app no manda nada y la recuperación de contraseña pasa por un
  // administrador.
  SMTP_HOST: optionalString
    .transform((v) => v?.trim())
    .refine(
      (v) => v === undefined || isMailHost(v),
      "must be a host name or an IP address, without protocol or port",
    ),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  // `starttls` y `tls` exigen cifrado y un certificado válido; `none` manda en claro.
  SMTP_SECURITY: z.enum(SMTP_SECURITY_MODES).default("starttls"),
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalSecret,
  // Dirección que firma los correos de la instalación.
  MAIL_FROM: optionalString
    .transform((v) => v?.trim())
    .refine(
      (v) => v === undefined || (v.length <= 254 && z.email().safeParse(v).success),
      "must be an email address",
    ),
  RUN_MODE: z.enum(["server", "serverless"]).default("server"),
  INSTANCE_COUNT: z.coerce.number().int().min(1).default(1),
  CACHE_DRIVER: z.enum(["memory", "postgres", "redis"]).default("postgres"),
  // La dirección de Redis, con su clave si la lleva. Su forma se lee en `redis-url.ts`, y el mensaje
  // nunca repite lo escrito: la dirección puede traer la clave.
  REDIS_URL: markSecret(
    optionalString.refine(
      (v) => v === undefined || readRedisUrl(v) !== undefined,
      "must be a redis:// or rediss:// address like redis://[user:password@]host[:port][/database]",
    ),
  ),
  // Plazos del cliente de Redis, en segundos (ADR 0097): conectar, cada comando y las señales de
  // vida de la conexión. Un Redis que no responde corta la operación en el plazo del comando y su
  // conexión se cierra; no hay un valor escrito en el código.
  REDIS_CONNECT_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(10),
  REDIS_COMMAND_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(3),
  REDIS_KEEPALIVE_SECONDS: z.coerce.number().int().min(1).max(7200).default(30),
  FILES_DRIVER: z.enum(["disk", "s3"]).default("disk"),
  FILES_DIR: optionalString,
  // Almacenamiento con protocolo S3. La dirección es obligatoria: el producto no supone ningún
  // proveedor, así que la instalación dice a qué servicio habla. Con `http://` solo se acepta hacia
  // la propia máquina o un servidor de `PLAINTEXT_NETWORKS` (regla en `dependencyProblems`).
  S3_ENDPOINT: optionalString.refine(
    (v) => v === undefined || /^https?:\/\/[^/?#]+\/?$/i.test(v),
    "must be an http:// or https:// address without a path",
  ),
  // Con quién se acepta hablar sin cifrar, además de la propia máquina (ADR 0120): el
  // almacén S3 con `http://` y, en modo serverless, la base sin TLS. Nombres de servidor, IP o
  // rangos, separados por comas. Vacío: solo la propia máquina.
  PLAINTEXT_NETWORKS: plaintextNetworks,
  S3_BUCKET: optionalString,
  S3_REGION: optionalString,
  // `path` pone el nombre del contenedor en la ruta; `virtual`, en el nombre del servidor.
  S3_URL_STYLE: z.enum(["path", "virtual"]).default("path"),
  S3_ACCESS_KEY_ID: optionalString,
  S3_SECRET_ACCESS_KEY: optionalSecret,
  // A qué redes pueden llegar los conectores. Las direcciones de metadatos de nube, las de enlace
  // local y las que no se enrutan se bloquean siempre, con cualquier ajuste. Las redes privadas,
  // esta misma máquina y el espacio compartido se permiten (`allow`, por defecto), no (`deny`) o
  // solo en los rangos de una lista. Ver docs/adr/0025-destinos-de-red.md.
  CONNECTOR_PRIVATE_NETWORKS: networkRule,
  // Rangos que los conectores no pueden alcanzar además, sean públicos o privados.
  CONNECTOR_BLOCKED_NETWORKS: addressList,
  // Los servicios de la propia instalación no se alcanzan nunca, diga lo que diga
  // CONNECTOR_PRIVATE_NETWORKS (ADR 0121): la base de la app, el almacén S3, Redis, APP_URL y
  // el PORT en que escucha salen solos de esta configuración. Aquí van los demás, los que ninguna
  // variable nombra (en modo servidor, `app` y `proxy` del compose): nombre o IP, con o sin puerto.
  // Sin puerto, el servidor entero.
  CONNECTOR_INSTALLATION_SERVICES: installationServices,
  // Los servicios de la instalación que las conexiones sí alcanzan: `database` (quien tiene sus
  // datos en el mismo servidor de Postgres que la app), `files`, `cache` o `app`. Vacío de fábrica.
  CONNECTOR_INSTALLATION_ALLOW: installationAllow,
  // Registra los widgets de prueba (los paquetes con `mixto.testOnly`) que trae el armado. Solo los
  // trae uno hecho con `MIXTO_BUILD_TEST_WIDGETS=1`, el de los recorridos y la verificación a mano
  // (ADR 0166); sin él, esta variable no tiene nada que registrar. Solo `1` los registra; de fábrica
  // no existen para nadie: publicar uno responde `unknown_widget_type` y el visor no lo dibuja. No es
  // para una instalación real.
  ENABLE_TEST_WIDGETS: z.enum(["", "0", "1"]).default("0"),
  // Límites de cada consulta. Son el techo: una conexión, un conjunto de datos o una petición
  // pueden bajarlos, nunca subirlos. Ver docs/adr/0031-motor-de-consultas.md.
  QUERY_MAX_ROWS: z.coerce.number().int().min(1).max(10_000_000).default(100_000),
  QUERY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  // Tamaño del resultado como va en la respuesta, en megabytes.
  QUERY_MAX_RESULT_MB: z.coerce.number().int().min(1).max(1024).default(50),
  // Lo que la fuente puede leer en una consulta, en gigabytes. Sirve en las fuentes que lo
  // informan o lo estiman.
  QUERY_MAX_READ_GB: z.coerce.number().int().min(1).max(1_000_000).default(10),
  // Archivos que sube una persona para consultarlos con SQL (ADR 0040). Es el techo de cada
  // archivo, en megabytes, y de las filas que puede tener una tabla cargada de una fuente sin SQL.
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(10_240).default(200),
  MATERIALIZATION_MAX_ROWS: z.coerce.number().int().min(1).max(1_000_000_000).default(5_000_000),
  // Datasets guardados (ADR 0269): lo más que puede tener la copia de un dataset, en filas y en
  // megabytes, y lo que pueden ocupar juntas las copias de un espacio. Un dataset puede pedir menos.
  // Quien instala pone el número que quiera: el máximo de aquí es solo hasta dónde se cuenta exacto.
  SAVED_DATASET_MAX_ROWS: z.coerce.number().int().min(1).default(5_000_000),
  SAVED_DATASET_MAX_MB: z.coerce.number().int().min(1).max(MB_EXACT).default(2048),
  SAVED_DATASETS_WORKSPACE_MAX_MB: z.coerce.number().int().min(1).max(MB_EXACT).default(10_240),
  // Concurrencia por conexión (tarea 11 de F1). Tope de consultas que corren a la vez contra una
  // misma conexión, sumando todas las instancias; una conexión puede bajarlo, nunca subirlo. Las
  // que no caben esperan en una cola corta: a lo más `QUERY_QUEUE_MAX` esperando y cada una hasta
  // `QUERY_QUEUE_WAIT_SECONDS`; pasado eso responden "demasiadas peticiones".
  QUERY_MAX_CONCURRENT: z.coerce.number().int().min(1).max(1000).default(4),
  QUERY_QUEUE_MAX: z.coerce.number().int().min(0).max(10_000).default(16),
  QUERY_QUEUE_WAIT_SECONDS: z.coerce.number().int().min(1).max(600).default(30),
  // Topes por persona (tarea 24, ADR 0114). Consultas de primer plano que puede tener corriendo una
  // persona, sumando todas sus conexiones e instancias; cuántas puede tener esperando en la cola de
  // una conexión (así no se queda con toda la cola); y cuántas consultas largas de primer plano puede
  // tener pendientes o corriendo. Un valor raro detiene el arranque. Mayor que el tope de la
  // conexión no es un error: manda el menor.
  QUERY_MAX_PER_PERSON: z.coerce.number().int().min(1).max(1000).default(6),
  QUERY_QUEUE_PER_PERSON: z.coerce.number().int().min(1).max(10_000).default(8),
  QUERY_JOBS_PER_PERSON: z.coerce.number().int().min(1).max(10_000).default(20),
  // Conexiones de lectura del almacén por instancia, entre todos sus espacios (sin valor, las del
  // pool de la base, `DATABASE_POOL_MAX`), y cuántas de ellas puede tener un solo espacio (sin valor,
  // la mitad hacia arriba, y nunca menos de una).
  MATERIALIZATION_POOL_MAX: z.coerce.number().int().min(1).max(500).optional(),
  MATERIALIZATION_POOL_MAX_PER_SPACE: z.coerce.number().int().min(1).max(500).optional(),
  // Consultas largas, que corren por la cola de tareas y se consultan por su número: el tiempo
  // máximo de una (el techo de `QUERY_TIMEOUT_SECONDS` solo vale para las que esperan la
  // respuesta) y cuántas horas se guarda su resultado.
  QUERY_JOB_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  QUERY_JOB_RESULT_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  // Caché de resultados (ADR 0041). La política por defecto de la instalación, en segundos: 0 es
  // "sin caché" (todo como antes). Un dataset o una conexión eligen otra.
  QUERY_CACHE_DEFAULT_SECONDS: z.coerce.number().int().min(0).max(31_536_000).default(0),
  // Qué recibe un agente de los datos de una conexión que no eligió su nivel (ADR 0271): `rows`
  // (filas, con lo sensible vacío), `aggregates` (solo cifras que juntan filas) o `structure` (nada
  // de los datos). Cada conexión elige el suyo en pantalla.
  AGENT_DATA_OUTPUT_DEFAULT: z.enum(AGENT_OUTPUT_LEVELS).default("rows"),
  // Cuánto vive como máximo un resultado guardado, también con la política manual. Lo que nadie
  // invalida no se acumula para siempre.
  QUERY_CACHE_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(8760).default(720),
  // Desde qué tamaño (ya comprimido, en kilobytes) un resultado va al almacenamiento de archivos
  // y en la caché queda solo su referencia.
  QUERY_CACHE_INLINE_MAX_KB: z.coerce.number().int().min(1).max(8192).default(256),
  // Cuántos días se guarda el historial de ejecuciones (`query_run`). La limpieza horaria borra lo
  // más viejo (ADR 0043).
  QUERY_RUN_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  // Talla de la instalación (`docs/metas-de-tamano.md`): de ella salen los valores de fábrica de
  // lo que depende de la memoria de la máquina. Hoy, los hilos que calculan las formas de las
  // páginas, el tope de memoria de cada uno y lo que ocupan las filas de los pedidos de formas en
  // curso (ADR 0175); cada uno se puede fijar aparte.
  INSTALLATION_SIZE: z.enum(SIZE_NAMES).default("small"),
  SHAPE_WORKERS: z.coerce.number().int().min(1).max(64).optional(),
  // En MiB. Menos de 128 no: con un tope chico para las filas, V8 aborta el proceso entero en vez
  // de terminar el hilo (ADR 0175, «Supuestos»).
  SHAPE_WORKER_MEMORY_MB: z.coerce.number().int().min(128).max(65_536).optional(),
  // En MiB: lo más que ocupan, sumadas, las filas de los pedidos de formas que esperan o corren.
  SHAPE_ROWS_MB: z.coerce.number().int().min(1).max(65_536).optional(),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
});

export const configSchema = base;

/**
 * Las variables que guardan un secreto, según cómo las declara este archivo (`markSecret`). Nada
 * más las lista: quien necesite saberlo (el inventario de llaves, su prueba) lee de aquí.
 */
export const SECRET_VARIABLES: readonly string[] = secretVariablesOf(base);

type RawEnv = Record<string, string | undefined>;

/** Cada tope compartido del límite de peticiones y el personal que tiene que superar. */
const RATE_LIMIT_PAIRS = [
  ["OIDC_CALLBACK_MAX_FAILURES", "OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS"],
  ["CONNECTION_TEST_MAX_PER_CONNECTION", "CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION"],
  ["CONNECTION_DRAFT_MAX_PER_WORKSPACE", "CONNECTION_DRAFT_MAX_PER_PERSON"],
] as const;

/**
 * Reglas que dependen de otras variables. Corren sobre el texto crudo, con los valores por
 * defecto, para nombrar también estas variables aunque falten otras.
 */
function dependencyProblems(env: RawEnv): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const runMode = env.RUN_MODE ?? "server";
  const cache = env.CACHE_DRIVER ?? "postgres";
  const files = env.FILES_DRIVER ?? "disk";
  const instances = Number(env.INSTANCE_COUNT ?? "1");
  const need = (variable: string, why: string) => {
    if (env[variable] === undefined) problems.push({ variable, problem: `is required ${why}` });
  };
  if (cache === "redis") {
    need("REDIS_URL", "when CACHE_DRIVER=redis");
  }
  // En modo serverless el disco no sirve: se avisa eso, no que falta la carpeta.
  if (files === "disk" && runMode !== "serverless") need("FILES_DIR", "when FILES_DRIVER=disk");
  if (files === "s3") {
    for (const name of [
      "S3_ENDPOINT",
      "S3_REGION",
      "S3_BUCKET",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
    ]) {
      need(name, "when FILES_DRIVER=s3");
    }
  }
  if (runMode === "serverless") {
    if (cache === "memory")
      problems.push({
        variable: "CACHE_DRIVER",
        problem: "cannot be memory when RUN_MODE=serverless",
      });
    if (files === "disk")
      problems.push({
        variable: "FILES_DRIVER",
        problem: "cannot be disk when RUN_MODE=serverless",
      });
    // Sin la dirección de quien pide no hay límite por dirección: una sola fuente podría agotar lo
    // que es de todos (la entrada con el proveedor) y llenar la fila de contraseñas (ADR
    // 0133). La plataforma siempre la pone en alguna cabecera; hay que decir en cuál.
    need(
      "CLIENT_IP_HEADER",
      "when RUN_MODE=serverless: set it to the header in which the platform puts the address of whoever makes the request (see docs/despliegue/serverless.md)",
    );
  }
  problems.push(...s3EndpointProblems(env));
  problems.push(...redisUrlProblems(env));
  // El secreto de las tareas viaja en cada llamada del programador externo: si fuera el mismo
  // que firma las sesiones, una filtración de uno comprometería al otro.
  if (env.TICK_SECRET !== undefined && env.TICK_SECRET === env.AUTH_SECRET)
    problems.push({ variable: "TICK_SECRET", problem: "must be different from AUTH_SECRET" });
  if (env.TRUSTED_PROXIES !== undefined) need("CLIENT_IP_HEADER", "when TRUSTED_PROXIES is set");
  // Lo largo no puede tener menos plazo que lo corto: una consulta que la app espera en una
  // petición podría cortarse antes en una tarea.
  // Se leen con su regla y su valor por defecto; uno inválido ya lo nombra la validación general.
  const shortQuery = base.shape.DATABASE_QUERY_TIMEOUT_SECONDS.safeParse(
    env.DATABASE_QUERY_TIMEOUT_SECONDS,
  );
  const longQuery = base.shape.DATABASE_LONG_QUERY_TIMEOUT_SECONDS.safeParse(
    env.DATABASE_LONG_QUERY_TIMEOUT_SECONDS,
  );
  if (shortQuery.success && longQuery.success && longQuery.data < shortQuery.data)
    problems.push({
      variable: "DATABASE_LONG_QUERY_TIMEOUT_SECONDS",
      problem: "must be at least DATABASE_QUERY_TIMEOUT_SECONDS",
    });
  // Un tope compartido tiene que ser mayor que lo que una sola persona gasta de él: si no, una
  // persona dejaría sin su salida a las demás (ADR 0125).
  for (const [shared, personal] of RATE_LIMIT_PAIRS) {
    const sharedValue = base.shape[shared].safeParse(env[shared]);
    const personalValue = base.shape[personal].safeParse(env[personal]);
    if (sharedValue.success && personalValue.success && sharedValue.data <= personalValue.data)
      problems.push({ variable: shared, problem: `must be greater than ${personal}` });
  }
  problems.push(...masterKeyProblems(env));
  // El proveedor de identidad se configura entero: sus tres datos van juntos.
  const oidc = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"];
  const oidcExtras = ["OIDC_NAME", "OIDC_SCOPES"];
  if ([...oidc, ...oidcExtras].some((name) => env[name] !== undefined)) {
    for (const name of oidc) need(name, "when any OIDC_ variable is set");
  }
  // El correo también se configura entero: servidor y remitente van juntos.
  const mail = ["SMTP_HOST", "MAIL_FROM"];
  const mailExtras = ["SMTP_PORT", "SMTP_SECURITY", "SMTP_USER", "SMTP_PASSWORD"];
  if ([...mail, ...mailExtras].some((name) => env[name] !== undefined)) {
    for (const name of mail) need(name, "when any SMTP_ variable or MAIL_FROM is set");
  }
  if (env.SMTP_USER !== undefined) need("SMTP_PASSWORD", "when SMTP_USER is set");
  if (env.SMTP_PASSWORD !== undefined) need("SMTP_USER", "when SMTP_PASSWORD is set");
  // Sin cifrado, el usuario y la contraseña del servidor de correo viajarían en claro.
  if (env.SMTP_SECURITY === "none" && env.SMTP_USER !== undefined)
    problems.push({
      variable: "SMTP_SECURITY",
      problem: "cannot be none when SMTP_USER is set",
    });
  if (cache === "memory" && instances > 1)
    problems.push({
      variable: "CACHE_DRIVER",
      problem: "cannot be memory when INSTANCE_COUNT is greater than 1",
    });
  return problems;
}

/**
 * El almacén S3 con `http://` manda en claro las firmas y los archivos. Solo se acepta hacia la
 * propia máquina o un servidor declarado en `PLAINTEXT_NETWORKS` (ADR 0120). Se decide por el
 * texto de la dirección, sin resolver nada. El problema nombra el servidor y no la dirección
 * entera: puede traer un usuario y una clave.
 */
function s3EndpointProblems(env: RawEnv): ConfigProblem[] {
  const endpoint = env.S3_ENDPOINT;
  if (endpoint === undefined || !/^http:/i.test(endpoint)) return [];
  // Una lista mal escrita ya la nombra la validación general: aquí se usa vacía.
  const declared = base.shape.PLAINTEXT_NETWORKS.safeParse(env.PLAINTEXT_NETWORKS);
  let host: string;
  try {
    host = normalizeHost(new URL(endpoint).hostname);
  } catch {
    return [{ variable: "S3_ENDPOINT", problem: "must be a valid address" }];
  }
  if (allowsPlaintext(host, declared.success ? declared.data : [])) return [];
  return [
    {
      variable: "S3_ENDPOINT",
      problem: `uses http:// to ${host}, which is not this machine or a server in PLAINTEXT_NETWORKS: use https://, or add the server to PLAINTEXT_NETWORKS`,
    },
  ];
}

/**
 * `REDIS_URL` con `redis://` manda en claro la clave de Redis y los resultados guardados de las
 * consultas. Pasa por la misma regla que el almacén: solo se acepta hacia la propia máquina o un
 * servidor declarado en `PLAINTEXT_NETWORKS` (ADR 0131, sobre el 0120), en modo servidor y en modo
 * serverless. `rediss://` no se toca. Solo cuenta con `CACHE_DRIVER=redis`: con otra caché la
 * dirección no se usa y nada viaja. Una dirección mal escrita ya la nombra la validación general.
 * El problema nombra el servidor y nunca la dirección entera, que trae la clave.
 */
function redisUrlProblems(env: RawEnv): ConfigProblem[] {
  if ((env.CACHE_DRIVER ?? "postgres") !== "redis" || env.REDIS_URL === undefined) return [];
  const target = readRedisUrl(env.REDIS_URL);
  if (target === undefined || target.tls) return [];
  // Una lista mal escrita ya la nombra la validación general: aquí se usa vacía.
  const declared = base.shape.PLAINTEXT_NETWORKS.safeParse(env.PLAINTEXT_NETWORKS);
  if (allowsPlaintext(target.host, declared.success ? declared.data : [])) return [];
  return [
    {
      variable: "REDIS_URL",
      problem: `uses redis:// to ${normalizeHost(target.host)}, which is not this machine or a server in PLAINTEXT_NETWORKS: use rediss://, or add the server to PLAINTEXT_NETWORKS`,
    },
  ];
}

/** Una misma llave en base64 se puede escribir de varias formas: las deja todas en una. */
function sameKeyText(text: string): string {
  return text.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
}

/**
 * Revisa la llave maestra y las que solo abren. El problema nombra la variable y la llave por
 * su identificador, nunca por su valor.
 */
function masterKeyProblems(env: RawEnv): ConfigProblem[] {
  const current = env.MASTER_KEY;
  // Si falta, ya lo dice la validación general.
  if (current === undefined) return [];
  const problems: ConfigProblem[] = [];
  const result = readSecretKeyring(current, env.MASTER_KEY_READ_ONLY);
  if (!result.ok) {
    for (const { source, problem } of result.problems) {
      problems.push({
        variable: source === "current" ? "MASTER_KEY" : "MASTER_KEY_READ_ONLY",
        problem,
      });
    }
  }
  // Cada secreto de la instalación tiene un solo trabajo: la llave que cifra lo guardado no
  // puede ser la misma que firma las sesiones o que autoriza las tareas. Se comparan sin
  // importar cómo esté escrito el base64 (corriente o para direcciones, con o sin relleno).
  const material = sameKeyText(current.slice(current.indexOf(":") + 1));
  for (const other of ["AUTH_SECRET", "TICK_SECRET"]) {
    const value = env[other];
    if (material !== "" && value !== undefined && sameKeyText(value) === material) {
      problems.push({ variable: "MASTER_KEY", problem: `must be different from ${other}` });
    }
  }
  return problems;
}

export type AppConfig = z.output<typeof base>;

export interface ConfigProblem {
  variable: string;
  problem: string;
}

/**
 * `NODE_TLS_REJECT_UNAUTHORIZED=0` apaga la comprobación de certificados de todo el proceso: la
 * base, el proveedor de identidad, el correo, el almacén y los conectores que dicen ir verificados
 * dejan de estarlo, y sus claves llegan a quien se ponga en medio (ADR 0120). La app no
 * arranca así. Se mira como lo mira Node: solo el texto `0` la apaga.
 */
export function disabledTlsProblems(env: Record<string, string | undefined>): ConfigProblem[] {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED !== "0") return [];
  return [
    {
      variable: "NODE_TLS_REJECT_UNAUTHORIZED",
      problem:
        "is 0, which turns off certificate checking for every connection: anyone in between could pose as the database or another service and read its password. Remove the variable. If a server uses your own certificate authority, give its certificate file in NODE_EXTRA_CA_CERTS",
    },
  ];
}

/** Valida las variables de entorno. Lanza un AppError `config_invalid` con todos los problemas. */
export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  // Una variable vacía cuenta como ausente.
  const clean = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""),
  );
  const result = base.safeParse(clean);
  const problems: ConfigProblem[] = result.success
    ? []
    : result.error.issues.map((issue) => {
        const variable = String(issue.path[0] ?? "(unknown)");
        return { variable, problem: clean[variable] === undefined ? "is missing" : issue.message };
      });
  problems.push(...dependencyProblems(clean), ...disabledTlsProblems(env));
  if (result.success && problems.length === 0) return result.data;

  throw configInvalidError(problems);
}

/**
 * El error de una configuración que no vale, con cada problema nombrando su variable. Lo lanza
 * `loadConfig` y lo lanzan las reglas que no caben aquí porque necesitan al conductor de la base
 * (`assertDatabaseTransport`): así el arranque lo escribe igual venga de donde venga.
 */
export function configInvalidError(problems: readonly ConfigProblem[]): AppError {
  const lines = problems.map((p) => `  - ${p.variable} ${p.problem}`).join("\n");
  return new AppError(
    "config_invalid",
    `Invalid configuration, the app will not start:\n${lines}`,
    {
      details: { problems: [...problems] },
    },
  );
}
