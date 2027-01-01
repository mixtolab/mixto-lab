import { createLogger } from "@mixto/core";
import { getConfig, servedOverHttps } from "../config";
import { getConnectorNetwork } from "../connector-network";
import { getDb } from "../db";
import { getSecretBox } from "../secrets";
import { clientAddress } from "./address";
import { createAuth } from "./auth";
import { createFlowBox } from "./flow-box";
import { createOidc, type ProviderFetch } from "./oidc";
import { createPasses, type PassesOf } from "./pass-cookies";
import type { ResetSetup } from "./password-reset";
import type { ProviderKind } from "./provider-kinds";
import { oidcLimitsFrom } from "./rate-limit";
import { createSecurityLog, type SecurityLog } from "./security-log";
import { type AuthService, createAuthService } from "./service";
import { createProviderRegistry, type SignInProvider } from "./sign-in-providers";

// The same as the database: a single instance per process, also when modules are reloaded.
const holder = globalThis as typeof globalThis & {
  __mixtoAuth?: AuthService;
  __mixtoProviders?: ReturnType<typeof createProviderRegistry>;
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

/**
 * How a provider is reached. The address of the one that is neither Google nor Apple is written by a
 * person in the app, so it goes out through the same guarded network as the connections (ADR 0121):
 * it never reaches the services of this installation.
 */
export const reachProvider = (kind: ProviderKind): ProviderFetch =>
  kind === "other"
    ? (url, init) => getConnectorNetwork().fetch(url, init)
    : (url, init) => fetch(url, init);

/** The identity providers people can sign in with today, in the order they are shown (ADR 0383). */
export function getSignInProviders(): Promise<SignInProvider[]> {
  if (!holder.__mixtoProviders) {
    const config = getConfig();
    const db = getDb();
    const logger = createLogger({ level: config.LOG_LEVEL });
    const common = {
      db,
      appUrl: config.APP_URL,
      flowBox: createFlowBox(config.AUTH_SECRET),
      logger,
      limits: oidcLimitsFrom(config),
      trackAddress: config.CLIENT_IP_HEADER !== undefined,
      discoveryRetryMs: config.OIDC_DISCOVERY_RETRY_SECONDS * 1000,
      securityLog: getSecurityLog(),
    };
    holder.__mixtoProviders = createProviderRegistry({
      config,
      db,
      box: getSecretBox(),
      logger,
      build: ({ id, kind, source, callbackPath }, settings) =>
        createOidc({
          ...common,
          id,
          callbackPath,
          settings,
          // What the server's variables say was written by whoever runs the server.
          ...(source === "server" ? {} : { reach: reachProvider(kind) }),
        }),
    });
  }
  return holder.__mixtoProviders.list();
}

/** What the rules of an administrator's password link need to know of them. */
export async function getResetSetup(): Promise<ResetSetup> {
  const issuers = (await getSignInProviders()).map((provider) => provider.issuer);
  return { providerConfigured: issuers.length > 0, issuers };
}

/** One of them, by what the start form or the flow says. */
export async function getSignInProvider(id: string): Promise<SignInProvider | null> {
  return (await getSignInProviders()).find((provider) => provider.id === id) ?? null;
}

/** The short cookies a provider's sign-in leaves for the next screen. */
export function getPasses(): PassesOf {
  return createPasses(createFlowBox(getConfig().AUTH_SECRET), { secure: usesSecureCookies() });
}

/** Whether the desktop app runs this: people sign in with a provider in their browser. */
export const inDesktopApp = (): boolean => getConfig().DESKTOP_APP === "1";

/** Whether cookies are marked as secure: when the app is served over https. */
export function usesSecureCookies(): boolean {
  return servedOverHttps();
}
