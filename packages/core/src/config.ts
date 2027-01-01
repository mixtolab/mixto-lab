/**
 * Configuration of the installation, validated at startup. If a variable is missing or has an
 * invalid value, the app does not start and the error names each variable with a problem.
 *
 * Nothing here names a platform: the installation chooses mode and adapters through variables.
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
 * What declares that a variable holds a secret: a key, a password, or an address with the password
 * inside. It is the only declaration (ADR 0113): `SECRET_VARIABLES` comes out of it and the key
 * inventory (`docs/security/key-inventory.md`) is checked against it. It does not change how the
 * variable is read or validated; it only names it. Every new secret variable is marked with
 * `markSecret`, `secret` or `optionalSecret`.
 */
const SECRET_MARK = { secret: true } as const;
export const markSecret = <T extends z.ZodType>(schema: T): T => schema.meta(SECRET_MARK);

/**
 * Whether the schema carries the mark, itself or what it wraps. Zod keeps the mark on the exact
 * schema that received it: `.refine` and `.min` preserve it, but `.transform`, `.optional`,
 * `.default` and `.partial()` return another schema that wraps the marked one and no longer shows
 * it. That is why it is also looked for inside, and the order in which the mark is chained makes no
 * difference.
 */
function carriesSecretMark(schema: z.ZodType): boolean {
  if (schema.meta()?.secret === true) return true;
  // What is wrapped: `innerType` (optional, default, nullable…) and the two sides of a `pipe`,
  // which is how zod builds a `.transform`.
  for (const part of ["innerType", "in", "out"]) {
    const inner: unknown = Reflect.get(schema.def, part);
    if (inner instanceof z.ZodType && carriesSecretMark(inner)) return true;
  }
  return false;
}

/** The variables of a schema that carry the secret mark, in the order they are declared. */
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

/** Comma-separated list of addresses or ranges (`10.0.0.0/8`). Empty if not given. */
const addressList = optionalString
  .transform(splitList)
  .refine(
    isAddressList,
    "must be a comma-separated list of IP addresses or ranges like 10.0.0.0/8",
  );

/** `allow`, `deny` or a list of addresses or ranges. Without a value, `allow`. */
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
 * Factory values of the sessions (ADR 0112). They live here, on their own, because they are used by
 * the rule below and by whoever sets up authentication without going through `loadConfig` (the
 * tests): that way there is a single factory value.
 * - The maximum life: 30 days from when the session was opened, even if it is used daily.
 * - The cap: ten open sessions per account; when one more is opened, the one used longest ago is
 *   closed.
 */
export const SESSION_MAX_AGE_HOURS_DEFAULT = 720;
export const SESSION_MAX_PER_ACCOUNT_DEFAULT = 10;
/** The longest maximum life that can be configured: one year. */
export const SESSION_MAX_AGE_HOURS_LIMIT = 8760;

/**
 * It is not configuration: the expiry every session is born with (ADR 0112), in milliseconds since
 * 1970. It has already passed, so the session opens nothing until the app makes it current, an
 * instant after writing it. It is here, next to the session values, because the app uses it and so
 * does the platform's cleanup, which does not delete a pending one while it may still serve.
 */
export const SESSION_PENDING_EXPIRES_AT_MS = 0;

/** Name or address of the mail server, without protocol, port or path. */
function isMailHost(value: string): boolean {
  if (z.ipv4().safeParse(value).success || z.ipv6().safeParse(value).success) return true;
  return isServerName(value);
}

/**
 * Who it is acceptable to talk to without encryption, besides the machine itself (ADR 0120): a
 * comma-separated list of server names and of IPs or ranges (`10.0.0.0/8`). Empty, only the machine
 * itself. Names are stored in lowercase. A name is never resolved: it matches by its text (see
 * `allowsPlaintext`).
 */
const plaintextNetworks = optionalString
  .transform((v) => splitList(v).map((item) => item.toLowerCase()))
  .refine(
    (items) => items.every((item) => isAddressOrRange(item) || isServerName(item)),
    "must be a comma-separated list of server names or IP addresses or ranges like 10.0.0.0/8",
  );

/**
 * Services of the installation itself that connections never reach, besides the ones that come from
 * this configuration (ADR 0121): names or IPs, with or without a port, separated by commas. The
 * form of each one is read by `readInstallationService`, the same one the network gateway uses.
 */
const installationServices = optionalString
  .transform((v) => splitList(v).map((item) => item.toLowerCase()))
  .refine(
    (items) => items.every((item) => readInstallationService(item) !== undefined),
    "must be a comma-separated list of server names or IP addresses, each with an optional port, like proxy, proxy:8080, 10.0.0.5:5432 or [fd00::5]:8080",
  );

/** Services of the installation that connections do reach (ADR 0121). Empty: none. */
const isAllowable = (item: string): item is InstallationAllowable =>
  INSTALLATION_ALLOWABLE.some((one) => one === item);
const installationAllow = optionalString
  .transform((v) => splitList(v).map((item) => item.toLowerCase()))
  .refine(
    (items) => items.every(isAllowable),
    `must be a comma-separated list of ${INSTALLATION_ALLOWABLE.join(", ")}`,
  )
  .transform((items) => items.filter(isAllowable));

/**
 * How mail travels to the server: encrypted from the start, encrypted on greeting or in the clear.
 */
export const SMTP_SECURITY_MODES = ["starttls", "tls", "none"] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY_MODES)[number];

/**
 * The address of the identity provider. The client secret and the identity of whoever signs in
 * travel through there: it has to be https. http is only accepted on the machine itself, for
 * testing.
 */
/** Whether an address can be that of an identity provider: https, or this same machine. */
export function isIssuerUrl(value: string): boolean {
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

/** Up to how many megabytes can be counted in bytes without losing any. */
const MB_EXACT = Math.floor(Number.MAX_SAFE_INTEGER / 1024 ** 2);

const base = z.object({
  // The address carries the password of the app's user inside.
  DATABASE_URL: markSecret(
    z
      .string()
      .url("must be a URL")
      .refine((v) => /^postgres(ql)?:\/\//.test(v), "must start with postgres:// or postgresql://"),
  ),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(500).default(10),
  // Deadlines of the database pool (ADR 0088), in seconds. Asking for a connection: taking a free
  // one or opening a new one; past the deadline, the request fails instead of waiting. Each query
  // of the app to its database: on expiry, it fails and its connection is closed. Long work (the
  // store loads, the queue tasks) has its own deadline per query; migrations have none. And how
  // long without traffic before each connection sends its first keepalive.
  DATABASE_CONNECT_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(10),
  DATABASE_QUERY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
  DATABASE_LONG_QUERY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  DATABASE_KEEPALIVE_SECONDS: z.coerce.number().int().min(1).max(7200).default(30),
  APP_URL: z
    .string()
    .url("must be a URL")
    .refine((v) => /^https?:\/\//i.test(v), "must start with http:// or https://"),
  // The port the app listens on. The Next server reads it (the standalone output), with 3000 by
  // default as Next does; here it is validated and the connectors rule uses it, which does not let
  // them reach the app itself through that port (ADR 0121).
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  AUTH_SECRET: secret(32),
  TICK_SECRET: secret(32),
  // Master key that encrypts the stored secrets, as `identifier:base64 of 32 bytes`. Its form is
  // checked further down, together with the keys that only open.
  MASTER_KEY: markSecret(z.string()),
  // Other keys that only open what is already stored, separated by commas. They serve while
  // rotating.
  MASTER_KEY_READ_ONLY: optionalSecret,
  // Where the address of the requester comes from. Without this no header is trusted, because
  // anyone can write it: it is only valid if a proxy of one's own sets it.
  CLIENT_IP_HEADER: optionalString
    .transform((v) => v?.trim().toLowerCase())
    .refine((v) => v === undefined || /^[a-z0-9-]+$/.test(v), "must be a header name"),
  TRUSTED_PROXIES: addressList,
  // Request limit (ADR 0125). They are caps per window; the windows are fixed (fifteen minutes for
  // the provider round trips, one hour for connection tests). They always run: there is no value
  // that turns them off. Each shared cap has to be higher than what a single person can spend of
  // it, or the app does not start. Where it is counted and why each key: ADR 0125. Identity
  // provider round trip: how many times the same flow cookie serves; how many round trips that did
  // not end in a sign-in one source address accepts (only with CLIENT_IP_HEADER) and how many all
  // together.
  OIDC_CALLBACK_MAX_PER_FLOW: z.coerce.number().int().min(1).max(20).default(3),
  OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS: z.coerce.number().int().min(1).max(10_000).default(20),
  OIDC_CALLBACK_MAX_FAILURES: z.coerce.number().int().min(1).max(100_000).default(200),
  // Start of the sign-in with the provider (ADR 0133): how many starts that did not end in a
  // sign-in one source address accepts every fifteen minutes (a start that ends in a sign-in is
  // discounted), and how many seconds a failure to read the provider's description is kept before
  // asking it again.
  OIDC_START_MAX_PER_ADDRESS: z.coerce.number().int().min(1).max(10_000).default(30),
  OIDC_DISCOVERY_RETRY_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
  // Connection tests per hour. Every test by one person, saved or draft; theirs on one saved
  // connection and everyone's on that connection; their drafts and those of a whole workspace. With
  // several caps on the same thing, the lowest wins.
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
  // Sessions (ADR 0112). The maximum life, in hours since the session was opened: once past, it is
  // not valid even if it was used yesterday, and one has to sign in again. And how many open
  // sessions an account can have at a time: when one more is opened, the one used longest ago is
  // closed.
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
  // Sign-in with an identity provider (OIDC). Optional: it is configured in full or not at all. The
  // address to register at the provider is APP_URL + /api/auth/oidc/callback.
  OIDC_ISSUER: optionalString.refine(
    (v) => v === undefined || isIssuerUrl(v),
    "must be an https:// URL without query or fragment (http:// only for localhost)",
  ),
  OIDC_CLIENT_ID: optionalString,
  OIDC_CLIENT_SECRET: optionalSecret,
  // Name shown on the sign-in button. Without it, the button carries a generic text.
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
  // The Google client this installation came with (ADR 0383): with it, Google needs no setting up in
  // the app. The desktop app brings that of its build. A client written in the app goes before it.
  GOOGLE_CLIENT_ID: optionalString,
  GOOGLE_CLIENT_SECRET: optionalSecret,
  // It is the desktop app that runs this: whoever uses it is alone on their computer, and an account
  // from elsewhere is opened in the browser of the system, not in the window. Only `1` says so.
  DESKTOP_APP: z.enum(["", "0", "1"]).default("0"),
  // Sending mail over SMTP. Optional: it is configured with SMTP_HOST and MAIL_FROM, or not at all.
  // Without mail, the app sends nothing and password recovery goes through an administrator.
  SMTP_HOST: optionalString
    .transform((v) => v?.trim())
    .refine(
      (v) => v === undefined || isMailHost(v),
      "must be a host name or an IP address, without protocol or port",
    ),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  // `starttls` and `tls` require encryption and a valid certificate; `none` sends in the clear.
  SMTP_SECURITY: z.enum(SMTP_SECURITY_MODES).default("starttls"),
  SMTP_USER: optionalString,
  SMTP_PASSWORD: optionalSecret,
  // Address that signs the installation's mail.
  MAIL_FROM: optionalString
    .transform((v) => v?.trim())
    .refine(
      (v) => v === undefined || (v.length <= 254 && z.email().safeParse(v).success),
      "must be an email address",
    ),
  RUN_MODE: z.enum(["server", "serverless"]).default("server"),
  INSTANCE_COUNT: z.coerce.number().int().min(1).default(1),
  CACHE_DRIVER: z.enum(["memory", "postgres", "redis"]).default("postgres"),
  // The Redis address, with its password if it carries one. Its form is read in `redis-url.ts`, and
  // the message never repeats what was written: the address may bring the password.
  REDIS_URL: markSecret(
    optionalString.refine(
      (v) => v === undefined || readRedisUrl(v) !== undefined,
      "must be a redis:// or rediss:// address like redis://[user:password@]host[:port][/database]",
    ),
  ),
  // Deadlines of the Redis client, in seconds (ADR 0097): connecting, each command and the
  // connection's keepalives. A Redis that does not answer cuts the operation at the command
  // deadline and its connection is closed; there is no value written in the code.
  REDIS_CONNECT_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(10),
  REDIS_COMMAND_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(3),
  REDIS_KEEPALIVE_SECONDS: z.coerce.number().int().min(1).max(7200).default(30),
  FILES_DRIVER: z.enum(["disk", "s3"]).default("disk"),
  FILES_DIR: optionalString,
  // Storage with the S3 protocol. The address is mandatory: the product assumes no provider, so the
  // installation says which service it talks to. With `http://` it is only accepted towards the
  // machine itself or a server in `PLAINTEXT_NETWORKS` (rule in `dependencyProblems`).
  S3_ENDPOINT: optionalString.refine(
    (v) => v === undefined || /^https?:\/\/[^/?#]+\/?$/i.test(v),
    "must be an http:// or https:// address without a path",
  ),
  // Who it is acceptable to talk to without encryption, besides the machine itself (ADR 0120): the
  // S3 store with `http://` and, in serverless mode, the database without TLS. Server names, IPs or
  // ranges, separated by commas. Empty: only the machine itself.
  PLAINTEXT_NETWORKS: plaintextNetworks,
  S3_BUCKET: optionalString,
  S3_REGION: optionalString,
  // `path` puts the bucket name in the path; `virtual`, in the server name.
  S3_URL_STYLE: z.enum(["path", "virtual"]).default("path"),
  S3_ACCESS_KEY_ID: optionalString,
  S3_SECRET_ACCESS_KEY: optionalSecret,
  // Which networks connectors can reach. Cloud metadata addresses, link-local ones and unroutable
  // ones are always blocked, with any setting. Private networks, this same machine and the shared
  // space are allowed (`allow`, by default), not allowed (`deny`) or allowed only in the ranges of
  // a list. See docs/adr/0025-network-destinations.md.
  CONNECTOR_PRIVATE_NETWORKS: networkRule,
  // Ranges that connectors cannot reach on top of that, public or private.
  CONNECTOR_BLOCKED_NETWORKS: addressList,
  // The services of the installation itself are never reached, whatever CONNECTOR_PRIVATE_NETWORKS
  // says (ADR 0121): the app's database, the S3 store, Redis, APP_URL and the PORT it listens on
  // come out of this configuration on their own. Here go the rest, the ones that no variable names
  // (in server mode, the compose `app` and `proxy`): name or IP, with or without a port. Without a
  // port, the whole server.
  CONNECTOR_INSTALLATION_SERVICES: installationServices,
  // The services of the installation that connections do reach: `database` (whoever has their data
  // on the same Postgres server as the app), `files`, `cache` or `app`. Empty out of the box.
  CONNECTOR_INSTALLATION_ALLOW: installationAllow,
  // Registers the test widgets (the packages with `mixto.testOnly`) that the build brings. Only a
  // build made with `MIXTO_BUILD_TEST_WIDGETS=1` brings them, the one for the end-to-end tests and
  // manual verification (ADR 0166); without it, this variable has nothing to register. Only `1`
  // registers them; out of the box they exist for nobody: publishing one answers
  // `unknown_widget_type` and the viewer does not draw it. It is not for a real installation.
  ENABLE_TEST_WIDGETS: z.enum(["", "0", "1"]).default("0"),
  // Limits of each query. They are the ceiling: a connection, a dataset or a request can lower
  // them, never raise them. See docs/adr/0031-query-engine.md.
  QUERY_MAX_ROWS: z.coerce.number().int().min(1).max(10_000_000).default(100_000),
  QUERY_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  // Size of the result as it goes in the response, in megabytes.
  QUERY_MAX_RESULT_MB: z.coerce.number().int().min(1).max(1024).default(50),
  // What the source can read in one query, in gigabytes. It works on sources that report it or
  // estimate it.
  QUERY_MAX_READ_GB: z.coerce.number().int().min(1).max(1_000_000).default(10),
  // Files that a person uploads to query them with SQL (ADR 0040). It is the ceiling of each file,
  // in megabytes, and of the rows that a table loaded from a source without SQL can have.
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(10_240).default(200),
  MATERIALIZATION_MAX_ROWS: z.coerce.number().int().min(1).max(1_000_000_000).default(5_000_000),
  // Saved datasets (ADR 0269): the most that a dataset's copy can have, in rows and in megabytes,
  // and what the copies of a workspace can take up together. A dataset can ask for less. Whoever
  // installs puts whatever number they want: the maximum here is only how far it counts exactly.
  SAVED_DATASET_MAX_ROWS: z.coerce.number().int().min(1).default(5_000_000),
  SAVED_DATASET_MAX_MB: z.coerce.number().int().min(1).max(MB_EXACT).default(2048),
  SAVED_DATASETS_WORKSPACE_MAX_MB: z.coerce.number().int().min(1).max(MB_EXACT).default(10_240),
  // Concurrency per connection (F1 task 11). Cap on queries running at once against the same
  // connection, adding up all instances; a connection can lower it, never raise it. Those that do
  // not fit wait in a short queue: at most `QUERY_QUEUE_MAX` waiting and each one up to
  // `QUERY_QUEUE_WAIT_SECONDS`; past that they answer "too many requests".
  QUERY_MAX_CONCURRENT: z.coerce.number().int().min(1).max(1000).default(4),
  QUERY_QUEUE_MAX: z.coerce.number().int().min(0).max(10_000).default(16),
  QUERY_QUEUE_WAIT_SECONDS: z.coerce.number().int().min(1).max(600).default(30),
  // Per-person caps (task 24, ADR 0114). Foreground queries that one person can have running, adding
  // up all their connections and instances; how many they can have waiting in one connection's queue
  // (so they do not take the whole queue); and how many long foreground queries they can have pending
  // or running. An odd value stops the startup. Higher than the connection's cap is not an error: the
  // lower one wins.
  QUERY_MAX_PER_PERSON: z.coerce.number().int().min(1).max(1000).default(6),
  QUERY_QUEUE_PER_PERSON: z.coerce.number().int().min(1).max(10_000).default(8),
  QUERY_JOBS_PER_PERSON: z.coerce.number().int().min(1).max(10_000).default(20),
  // Read connections to the store per instance, across all its workspaces (without a value, those of
  // the database pool, `DATABASE_POOL_MAX`), and how many of them a single workspace can have
  // (without a value, half rounded up, and never fewer than one).
  MATERIALIZATION_POOL_MAX: z.coerce.number().int().min(1).max(500).optional(),
  MATERIALIZATION_POOL_MAX_PER_SPACE: z.coerce.number().int().min(1).max(500).optional(),
  // Long queries, which run through the task queue and are looked up by their number: the maximum
  // time of one (the ceiling of `QUERY_TIMEOUT_SECONDS` only applies to those waiting for the
  // response) and how many hours their result is kept.
  QUERY_JOB_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  QUERY_JOB_RESULT_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  // Result cache (ADR 0041). The installation's default policy, in seconds: 0 is "no cache"
  // (everything as before). A dataset or a connection chooses another.
  QUERY_CACHE_DEFAULT_SECONDS: z.coerce.number().int().min(0).max(31_536_000).default(0),
  // What an agent receives from the data of a connection that did not choose its level (ADR 0271):
  // `rows` (rows, with what is sensitive empty), `aggregates` (only figures that put rows together)
  // or `structure` (nothing of the data). Each connection chooses its own on screen.
  AGENT_DATA_OUTPUT_DEFAULT: z.enum(AGENT_OUTPUT_LEVELS).default("rows"),
  // How long a stored result lives at most, also with the manual policy. What nobody invalidates
  // does not pile up forever.
  QUERY_CACHE_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(8760).default(720),
  // From what size (already compressed, in kilobytes) a result goes to file storage and only its
  // reference stays in the cache.
  QUERY_CACHE_INLINE_MAX_KB: z.coerce.number().int().min(1).max(8192).default(256),
  // How many days the run history (`query_run`) is kept. The hourly cleanup deletes the oldest (ADR
  // 0043).
  QUERY_RUN_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  // Size of the installation (`docs/size-targets.md`): the factory values of whatever depends on
  // the machine's memory come from it. Today, the threads that compute the shapes of pages, the
  // memory cap of each one and what the rows of the shape requests in progress take up (ADR 0175);
  // each one can be set separately.
  INSTALLATION_SIZE: z.enum(SIZE_NAMES).default("small"),
  SHAPE_WORKERS: z.coerce.number().int().min(1).max(64).optional(),
  // In MiB. No less than 128: with a small cap for the rows, V8 aborts the whole process instead of
  // ending the thread (ADR 0175, «Assumptions»).
  SHAPE_WORKER_MEMORY_MB: z.coerce.number().int().min(128).max(65_536).optional(),
  // In MiB: the most that the rows of the shape requests waiting or running take up, added
  // together.
  SHAPE_ROWS_MB: z.coerce.number().int().min(1).max(65_536).optional(),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
});

export const configSchema = base;

/**
 * The variables that hold a secret, according to how this file declares them (`markSecret`).
 * Nothing else lists them: whoever needs to know (the key inventory, its test) reads from here.
 */
export const SECRET_VARIABLES: readonly string[] = secretVariablesOf(base);

type RawEnv = Record<string, string | undefined>;

/** Each shared cap of the request limit and the personal one it has to exceed. */
const RATE_LIMIT_PAIRS = [
  ["OIDC_CALLBACK_MAX_FAILURES", "OIDC_CALLBACK_MAX_FAILURES_PER_ADDRESS"],
  ["CONNECTION_TEST_MAX_PER_CONNECTION", "CONNECTION_TEST_MAX_PER_PERSON_AND_CONNECTION"],
  ["CONNECTION_DRAFT_MAX_PER_WORKSPACE", "CONNECTION_DRAFT_MAX_PER_PERSON"],
] as const;

/**
 * Rules that depend on other variables. They run over the raw text, with the default values, so
 * that these variables are also named even if others are missing.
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
  // In serverless mode the disk is of no use: that is what gets reported, not that the folder is
  // missing.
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
    // Without the address of the requester there is no per-address limit: a single source could
    // exhaust what belongs to everyone (the sign-in with the provider) and fill the password queue
    // (ADR 0133). The platform always puts it in some header; one has to say which.
    need(
      "CLIENT_IP_HEADER",
      "when RUN_MODE=serverless: set it to the header in which the platform puts the address of whoever makes the request (see docs/deployment/serverless.md)",
    );
  }
  problems.push(...s3EndpointProblems(env));
  problems.push(...redisUrlProblems(env));
  // The secret of the tasks travels in each call from the external scheduler: if it were the same
  // one that signs the sessions, a leak of one would compromise the other.
  if (env.TICK_SECRET !== undefined && env.TICK_SECRET === env.AUTH_SECRET)
    problems.push({ variable: "TICK_SECRET", problem: "must be different from AUTH_SECRET" });
  if (env.TRUSTED_PROXIES !== undefined) need("CLIENT_IP_HEADER", "when TRUSTED_PROXIES is set");
  // Long work cannot have less time than short work: a query that the app waits for in a request
  // could be cut off earlier in a task. They are read with their rule and their default value; the
  // general validation already names an invalid one.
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
  // A shared cap has to be higher than what a single person spends of it: otherwise, one person
  // would leave the others without their way out (ADR 0125).
  for (const [shared, personal] of RATE_LIMIT_PAIRS) {
    const sharedValue = base.shape[shared].safeParse(env[shared]);
    const personalValue = base.shape[personal].safeParse(env[personal]);
    if (sharedValue.success && personalValue.success && sharedValue.data <= personalValue.data)
      problems.push({ variable: shared, problem: `must be greater than ${personal}` });
  }
  problems.push(...masterKeyProblems(env));
  // The identity provider is configured in full: its three pieces of data go together.
  const oidc = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"];
  const oidcExtras = ["OIDC_NAME", "OIDC_SCOPES"];
  if ([...oidc, ...oidcExtras].some((name) => env[name] !== undefined)) {
    for (const name of oidc) need(name, "when any OIDC_ variable is set");
  }
  if (env.GOOGLE_CLIENT_ID !== undefined)
    need("GOOGLE_CLIENT_SECRET", "when GOOGLE_CLIENT_ID is set");
  if (env.GOOGLE_CLIENT_SECRET !== undefined)
    need("GOOGLE_CLIENT_ID", "when GOOGLE_CLIENT_SECRET is set");
  // Mail is also configured in full: server and sender go together.
  const mail = ["SMTP_HOST", "MAIL_FROM"];
  const mailExtras = ["SMTP_PORT", "SMTP_SECURITY", "SMTP_USER", "SMTP_PASSWORD"];
  if ([...mail, ...mailExtras].some((name) => env[name] !== undefined)) {
    for (const name of mail) need(name, "when any SMTP_ variable or MAIL_FROM is set");
  }
  if (env.SMTP_USER !== undefined) need("SMTP_PASSWORD", "when SMTP_USER is set");
  if (env.SMTP_PASSWORD !== undefined) need("SMTP_USER", "when SMTP_PASSWORD is set");
  // Without encryption, the user and password of the mail server would travel in the clear.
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
 * The S3 store with `http://` sends the signatures and the files in the clear. It is only accepted
 * towards the machine itself or a server declared in `PLAINTEXT_NETWORKS` (ADR 0120). It is decided
 * by the text of the address, without resolving anything. The problem names the server and not the
 * whole address: it may bring a user and a password.
 */
function s3EndpointProblems(env: RawEnv): ConfigProblem[] {
  const endpoint = env.S3_ENDPOINT;
  if (endpoint === undefined || !/^http:/i.test(endpoint)) return [];
  // The general validation already names a badly written list: here it is used empty.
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
 * `REDIS_URL` with `redis://` sends the Redis password and the stored query results in the clear.
 * It goes through the same rule as the store: it is only accepted towards the machine itself or a
 * server declared in `PLAINTEXT_NETWORKS` (ADR 0131, on top of 0120), in server mode and in
 * serverless mode. `rediss://` is left alone. It only counts with `CACHE_DRIVER=redis`: with
 * another cache the address is not used and nothing travels. The general validation already names a
 * badly written address. The problem names the server and never the whole address, which brings the
 * password.
 */
function redisUrlProblems(env: RawEnv): ConfigProblem[] {
  if ((env.CACHE_DRIVER ?? "postgres") !== "redis" || env.REDIS_URL === undefined) return [];
  const target = readRedisUrl(env.REDIS_URL);
  if (target === undefined || target.tls) return [];
  // The general validation already names a badly written list: here it is used empty.
  const declared = base.shape.PLAINTEXT_NETWORKS.safeParse(env.PLAINTEXT_NETWORKS);
  if (allowsPlaintext(target.host, declared.success ? declared.data : [])) return [];
  return [
    {
      variable: "REDIS_URL",
      problem: `uses redis:// to ${normalizeHost(target.host)}, which is not this machine or a server in PLAINTEXT_NETWORKS: use rediss://, or add the server to PLAINTEXT_NETWORKS`,
    },
  ];
}

/** The same base64 key can be written in several ways: this leaves them all as one. */
function sameKeyText(text: string): string {
  return text.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
}

/**
 * Checks the master key and those that only open. The problem names the variable and the key by its
 * identifier, never by its value.
 */
function masterKeyProblems(env: RawEnv): ConfigProblem[] {
  const current = env.MASTER_KEY;
  // If it is missing, the general validation already says so.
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
  // Each secret of the installation has a single job: the key that encrypts what is stored cannot
  // be the same one that signs the sessions or authorizes the tasks. They are compared regardless
  // of how the base64 is written (standard or URL-safe, with or without padding).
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
 * `NODE_TLS_REJECT_UNAUTHORIZED=0` turns off certificate checking for the whole process: the
 * database, the identity provider, the mail, the store and the connectors that claim to be verified
 * stop being so, and their passwords reach whoever gets in the middle (ADR 0120). The app does not
 * start like that. It is looked at the way Node looks at it: only the text `0` turns it off.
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

/**
 * Validates the environment variables. Throws an AppError `config_invalid` with all the problems.
 */
export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  // An empty variable counts as absent.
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
 * The error of an invalid configuration, with each problem naming its variable. `loadConfig` throws
 * it, and so do the rules that do not fit here because they need the database driver
 * (`assertDatabaseTransport`): that way the startup writes it the same wherever it comes from.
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
