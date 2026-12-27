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

// Igual que la base: una sola instancia por proceso, también cuando los módulos se recargan.
const holder = globalThis as typeof globalThis & {
  __mixtoAuth?: AuthService;
  __mixtoOidc?: Oidc | null;
  __mixtoSecurityLog?: SecurityLog;
};

/** La dirección de quien pide, para el registro de seguridad: solo si la instalación la configuró. */
export function addressOfRequest(headers: Headers): string | null {
  return clientAddress(headers, getConfig());
}

/**
 * El registro de seguridad de este proceso. Es uno solo para toda la app: el tope de líneas por
 * ventana se cuenta aquí, así que dos instancias contarían cada una por su lado (ADR 0122).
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

/** La entrada con proveedor de identidad, o nulo si la instalación no configuró uno. */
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

/** Si las cookies van marcadas como seguras: cuando la app se sirve por https. */
export function usesSecureCookies(): boolean {
  return servedOverHttps();
}
