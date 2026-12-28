/**
 * Qué servicios reales tiene que haber para correr las pruebas (ADR 0107). Sin vitest ni
 * Playwright: lo usan las dos herramientas, cada una con su forma de registrar una prueba.
 *
 * Una suite que necesita un servicio de verdad (Redis, S3, un Postgres 17, un MySQL, un SQL Server, un MongoDB)
 * lee sus variables (`TEST_REDIS_URL`).
 * Sin ellas se salta: así se puede correr todo en una máquina sin Docker. Pero un salto callado en
 * el CI es una suite que dejó de probar sin que nadie lo vea (pasó con Redis: el CI exportaba la
 * variable y turbo se la quitaba a las pruebas). Por eso `MIXTO_TEST_REQUIRE_SERVICES` lista los
 * servicios que **tienen que estar**: si uno está en la lista y falta una de sus variables, la
 * suite falla diciendo cuál, en vez de saltarse.
 */

/** La variable que lista los servicios obligatorios, separados por comas: `redis` o `postgres,redis,s3,pg17,mysql,mariadb`. */
export const REQUIRE_SERVICES_VARIABLE = "MIXTO_TEST_REQUIRE_SERVICES";

/**
 * Los nombres que acepta la lista. Un nombre que no esté aquí es un error, no un servicio que
 * nadie exige: un `rdis` mal escrito no puede dejar sin exigir a Redis.
 */
export const KNOWN_TEST_SERVICES = [
  "postgres",
  "redis",
  "s3",
  "pg17",
  "mysql",
  "mariadb",
  "sqlserver",
  "mongodb",
] as const;
export type TestService = (typeof KNOWN_TEST_SERVICES)[number];

/** Las variables que describen el servicio S3 de las pruebas. */
export const S3_TEST_VARIABLES = [
  "TEST_S3_ENDPOINT",
  "TEST_S3_REGION",
  "TEST_S3_BUCKET",
  "TEST_S3_ACCESS_KEY_ID",
  "TEST_S3_SECRET_ACCESS_KEY",
] as const;

/** La variable del Postgres 17 de las pruebas (las que piden `transaction_timeout`). */
export const PG17_TEST_VARIABLES = ["TEST_PG17_URL"] as const;

type Env = Readonly<Record<string, string | undefined>>;

/** Los servicios que la corrida exige. Lanza si la lista nombra uno que no existe. */
export function requiredServices(env: Env = process.env): ReadonlySet<string> {
  const names = (env[REQUIRE_SERVICES_VARIABLE] ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== "");
  const unknown = names.filter(
    (name) => !(KNOWN_TEST_SERVICES as readonly string[]).includes(name),
  );
  if (unknown.length > 0) {
    throw new Error(
      `${REQUIRE_SERVICES_VARIABLE} names services that do not exist: ${unknown.join(", ")}. ` +
        `Known: ${KNOWN_TEST_SERVICES.join(", ")}`,
    );
  }
  return new Set(names);
}

export interface ServiceCheck {
  readonly service: TestService;
  /** Las variables del servicio que faltan o están en blanco. */
  readonly missing: readonly string[];
  /** Si la corrida exige este servicio (está en `MIXTO_TEST_REQUIRE_SERVICES`). */
  readonly required: boolean;
  /** `ready`: están todas las variables y se corre. `fail`: faltan y se exige. `skip`: faltan y no se exige. */
  readonly outcome: "ready" | "fail" | "skip";
}

export function checkService(
  service: TestService,
  variables: readonly string[],
  env: Env = process.env,
): ServiceCheck {
  const missing = variables.filter((name) => (env[name] ?? "").trim() === "");
  const required = requiredServices(env).has(service);
  const outcome = missing.length === 0 ? "ready" : required ? "fail" : "skip";
  return { service, missing, required, outcome };
}

/** Lo que dice la prueba que falla porque falta un servicio que se exige. */
export function missingServiceMessage(check: ServiceCheck): string {
  return (
    `The ${check.service} service is required (${REQUIRE_SERVICES_VARIABLE}) but ` +
    `${check.missing.join(", ")} ${check.missing.length === 1 ? "is" : "are"} missing: ` +
    `start the service and export ${check.missing.length === 1 ? "it" : "them"}, or take ` +
    `${check.service} out of ${REQUIRE_SERVICES_VARIABLE} to skip these tests`
  );
}
