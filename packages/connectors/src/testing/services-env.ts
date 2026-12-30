/**
 * Which real services there have to be to run the tests (ADR 0107). Without vitest or Playwright: both tools
 * use it, each with its way of registering a test.
 *
 * A suite that needs a real service (Redis, S3, a Postgres 17, a MySQL, a SQL Server, a MongoDB) reads its
 * variables (`TEST_REDIS_URL`). Without them it is skipped: that way everything can be run on a machine
 * without Docker. But a silent skip in CI is a suite that stopped testing without anyone seeing it (it
 * happened with Redis: CI exported the variable and turbo took it away from the tests). That is why
 * `MIXTO_TEST_REQUIRE_SERVICES` lists the services that **have to be there**: if one is on the list and one
 * of its variables is missing, the suite fails saying which, instead of being skipped.
 */

/**
 * The variable that lists the mandatory services, comma separated: `redis` or
 * `postgres,redis,s3,pg17,mysql,mariadb`.
 */
export const REQUIRE_SERVICES_VARIABLE = "MIXTO_TEST_REQUIRE_SERVICES";

/**
 * The names the list accepts. A name not here is an error, not a service nobody demands: a
 * misspelled `rdis` cannot leave Redis undemanded.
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

/** The variables that describe the test S3 service. */
export const S3_TEST_VARIABLES = [
  "TEST_S3_ENDPOINT",
  "TEST_S3_REGION",
  "TEST_S3_BUCKET",
  "TEST_S3_ACCESS_KEY_ID",
  "TEST_S3_SECRET_ACCESS_KEY",
] as const;

/** The variable of the test Postgres 17 (those that ask for `transaction_timeout`). */
export const PG17_TEST_VARIABLES = ["TEST_PG17_URL"] as const;

type Env = Readonly<Record<string, string | undefined>>;

/** The services the run demands. Throws if the list names one that does not exist. */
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
  /** The service variables that are missing or blank. */
  readonly missing: readonly string[];
  /** Whether the run demands this service (it is in `MIXTO_TEST_REQUIRE_SERVICES`). */
  readonly required: boolean;
  /**
   * `ready`: all variables are there and it runs. `fail`: they are missing and it is demanded. `skip`: they
   * are missing and it is not demanded.
   */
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

/** What the test that fails for a missing demanded service says. */
export function missingServiceMessage(check: ServiceCheck): string {
  return (
    `The ${check.service} service is required (${REQUIRE_SERVICES_VARIABLE}) but ` +
    `${check.missing.join(", ")} ${check.missing.length === 1 ? "is" : "are"} missing: ` +
    `start the service and export ${check.missing.length === 1 ? "it" : "them"}, or take ` +
    `${check.service} out of ${REQUIRE_SERVICES_VARIABLE} to skip these tests`
  );
}
