/**
 * The network gateway of the connectors, one per process, with the installation's target rule
 * (`CONNECTOR_PRIVATE_NETWORKS` and `CONNECTOR_BLOCKED_NETWORKS`) and the list of its own services,
 * which are never reached (ADR 0121). Every connector goes out to the network through here: the
 * connector packages open no connections on their own.
 */
import type { ConnectorNetwork } from "@mixto/connectors";
import {
  createGuardedNetwork,
  type GuardedNetworkOptions,
  type Installation,
  installationFrom,
  type NetworkPolicy,
  networkPolicyFrom,
  type ServiceAddress,
} from "@mixto/connectors/network";
import {
  type AppConfig,
  AppError,
  type ConfigProblem,
  configInvalidError,
  createLogger,
  type Logger,
  readRedisUrl,
} from "@mixto/core";
import { readDatabaseTransport } from "@mixto/db";
import { s3RequestHost } from "@mixto/platform";
import { getConfig } from "./config";

type NetworkSettings = Pick<AppConfig, "CONNECTOR_PRIVATE_NETWORKS" | "CONNECTOR_BLOCKED_NETWORKS">;

/**
 * The target rule the configuration says. The configuration already checked the shape of the
 * variables; if even so a range cannot be read, the error names the variable, as at startup.
 */
export function connectorNetworkPolicy(config: NetworkSettings): NetworkPolicy {
  const result = networkPolicyFrom({
    privateNetworks: config.CONNECTOR_PRIVATE_NETWORKS,
    blocked: config.CONNECTOR_BLOCKED_NETWORKS,
  });
  if (result.ok) return result.policy;
  const lines = result.problems.map((p) => `  - ${p.variable} ${p.problem}`).join("\n");
  throw new AppError("config_invalid", `Invalid configuration, the app will not start:\n${lines}`, {
    details: { problems: result.problems },
  });
}

type InstallationSettings = Pick<
  AppConfig,
  | "DATABASE_URL"
  | "S3_ENDPOINT"
  | "S3_BUCKET"
  | "S3_URL_STYLE"
  | "REDIS_URL"
  | "APP_URL"
  | "PORT"
  | "CONNECTOR_INSTALLATION_SERVICES"
  | "CONNECTOR_INSTALLATION_ALLOW"
>;

/** The server and port of an http or https address: the written port or that of the protocol. */
function webAddress(url: URL): ServiceAddress {
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  return { host: url.hostname, port };
}

/**
 * The list of the installation's own services, from the configuration (ADR 0121). Each server is
 * read from whoever connects, not from a copy of their logic: the database, from the Postgres
 * driver (`readDatabaseTransport`, which gathers `?host=`, `PGHOST` and `PGPORT`); the store, from
 * the store itself (`s3RequestHost`, which in `virtual` style is `<bucket>.<server>`). If something
 * cannot be read, the startup stops naming the variable.
 */
export function connectorInstallation(config: InstallationSettings): Installation {
  const problems: ConfigProblem[] = [];
  const database = readDatabaseTransport(config.DATABASE_URL);
  if (database === undefined) {
    problems.push({
      variable: "DATABASE_URL",
      problem: "could not be read by the database driver: check its sslmode and ssl settings",
    });
  }
  const files: ServiceAddress[] = [];
  if (config.S3_ENDPOINT !== undefined) {
    const endpoint = new URL(config.S3_ENDPOINT);
    files.push(webAddress(endpoint));
    if (config.S3_URL_STYLE === "virtual" && config.S3_BUCKET !== undefined) {
      const host = s3RequestHost({
        endpoint: config.S3_ENDPOINT,
        bucket: config.S3_BUCKET,
        urlStyle: config.S3_URL_STYLE,
      });
      files.push(webAddress(new URL(`${endpoint.protocol}//${host}`)));
    }
  }
  const redis = config.REDIS_URL === undefined ? undefined : readRedisUrl(config.REDIS_URL);
  const result = installationFrom({
    database: database === undefined ? undefined : { host: database.host, port: database.port },
    files,
    cache: redis === undefined ? undefined : { host: redis.host, port: redis.port },
    app: webAddress(new URL(config.APP_URL)),
    listenPort: config.PORT,
    declared: config.CONNECTOR_INSTALLATION_SERVICES,
    allow: config.CONNECTOR_INSTALLATION_ALLOW,
  });
  if (!result.ok) problems.push(...result.problems);
  if (problems.length > 0 || !result.ok) throw configInvalidError(problems);
  return result.installation;
}

/** How the gateway is built: the rule, the installation list and where what fails is warned. */
export function connectorNetworkOptions(
  config: NetworkSettings & InstallationSettings,
  logger: Logger,
): GuardedNetworkOptions {
  return {
    policy: connectorNetworkPolicy(config),
    installation: connectorInstallation(config),
    // With a name of the list that does not resolve, every connection to a private network fails:
    // whoever administers has to know which and from which variable it comes.
    onInstallationUnresolved: (problem) =>
      logger.warn("connector.installation_unresolved", { ...problem }),
  };
}

const holder = globalThis as typeof globalThis & { __mixtoConnectorNetwork?: ConnectorNetwork };

export function getConnectorNetwork(): ConnectorNetwork {
  if (holder.__mixtoConnectorNetwork === undefined) {
    const config = getConfig();
    holder.__mixtoConnectorNetwork = createGuardedNetwork(
      connectorNetworkOptions(config, createLogger({ level: config.LOG_LEVEL })),
    );
  }
  return holder.__mixtoConnectorNetwork;
}
