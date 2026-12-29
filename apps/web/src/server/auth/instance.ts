import { createLogger } from "@mixto/core";
import { getConfig, servedOverHttps } from "../config";
import { getDb } from "../db";
import { clientAddress } from "./address";
import { createAuth } from "./auth";
import { createFlowBox } from "./flow-box";
import { createOidc, type Oidc, oidcSettingsFrom } from "./oidc";
import { oidcLimitsFrom } from "./rate-limit";
import { createSecurityLog, type SecurityLog } from "./security-log";
import { type AuthService, createAuthService } from "./service";

// The same as the database: a single instance per process, also when modules are reloaded.
const holder = globalThis as typeof globalThis & {
  __mixtoAuth?: AuthService;
  __mixtoOidc?: Oidc | null;
  __mixtoSecurityLog?: SecurityLog;
};

/** The address of whoever asks, for the security log: only if the installation configured it. */
export function addressOfRequest(headers: Headers): string | null {
  return clientAddress(headers, getConfig());
}

/**
 * The security log of this process. There is a single one for the whole app: the cap of lines per
 * window is counted here, so two instances would each count on their own (ADR 0122).
 */
export function getSecurityLog(): SecurityLog {
  if (!holder.__mixtoSecurityLog) {
    const logger = createLogger({ level: getConfig().LOG_LEVEL });
    holder.__mixtoSecurityLog = createSecurityLog({ logger });
  }
  return holder.__mixtoSecurityLog;
}

export function getAuthService(): AuthService {
  if (!holder.__mixtoAuth) {
    const config = getConfig();
    const logger = createLogger({ level: config.LOG_LEVEL });
    const db = getDb();
    const securityLog = getSecurityLog();
    holder.__mixtoAuth = createAuthService(
      createAuth({ db, config, logger, securityLog }),
      db,
      logger,
      {
        securityLog,
        addressOf: addressOfRequest,
      },
    );
  }
  return holder.__mixtoAuth;
}

/** The sign-in with identity provider, or null if the installation did not configure one. */
export function getOidc(): Oidc | null {
  if (holder.__mixtoOidc === undefined) {
    const config = getConfig();
    const settings = oidcSettingsFrom(config);
    holder.__mixtoOidc = settings
      ? createOidc({
          db: getDb(),
          settings,
          appUrl: config.APP_URL,
          flowBox: createFlowBox(config.AUTH_SECRET),
          logger: createLogger({ level: config.LOG_LEVEL }),
          limits: oidcLimitsFrom(config),
          trackAddress: config.CLIENT_IP_HEADER !== undefined,
          discoveryRetryMs: config.OIDC_DISCOVERY_RETRY_SECONDS * 1000,
          securityLog: getSecurityLog(),
        })
      : null;
  }
  return holder.__mixtoOidc;
}

/** Whether cookies are marked as secure: when the app is served over https. */
export function usesSecureCookies(): boolean {
  return servedOverHttps();
}
