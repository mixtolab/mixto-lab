/**
 * The identity providers of the installation (ADR 0383). They come from three places: the variables
 * of the server (`OIDC_*`), what an owner set up in the app (`sign_in_provider`) and the Google
 * client the installation came with. There is one of each kind at most, and what the server says
 * goes first: nobody changes it from the app.
 */
import type { AppConfig, Logger, SecretBox } from "@mixto/core";
import { type DatabaseExecutor, signInProvider, signInSecretContext } from "@mixto/db";
import { signAppleSecret } from "./apple-secret";
import { type Oidc, type OidcSettings, oidcSettingsFrom, SERVER_PROVIDER } from "./oidc";
import {
  APPLE_ISSUER,
  brandOf,
  callbackPathOf,
  GOOGLE_ISSUER,
  OIDC_CALLBACK_PATH,
  PROVIDER_KINDS,
  type ProviderKind,
} from "./provider-kinds";

export type ProviderRow = typeof signInProvider.$inferSelect;

/** Where a provider comes from: only what was set up in the app is changed in the app. */
export type ProviderSource = "server" | "app" | "installation";

/** What the screens may know of a provider that is on. None of it is a secret. */
export interface ProviderInfo {
  /** What the start form says and the flow carries. */
  id: string;
  kind: ProviderKind;
  source: ProviderSource;
  issuer: string;
  /** What its button says. Null: nobody gave it a name. */
  name: string | null;
  /** Where it returns people. */
  callbackPath: string;
}

export interface SignInProvider extends ProviderInfo {
  oidc: Oidc;
}

/** A provider that is on, with what is needed to talk to it and its secret still closed. */
export interface ProviderSetup extends ProviderInfo {
  clientId: string;
  scopes: string;
  secret: { plain: string } | { row: ProviderRow };
}

export type ProviderConfig = Pick<
  AppConfig,
  | "OIDC_ISSUER"
  | "OIDC_CLIENT_ID"
  | "OIDC_CLIENT_SECRET"
  | "OIDC_NAME"
  | "OIDC_SCOPES"
  | "GOOGLE_CLIENT_ID"
  | "GOOGLE_CLIENT_SECRET"
  | "DESKTOP_APP"
>;

const BRAND_NAMES: Record<ProviderKind, string | null> = {
  google: "Google",
  apple: "Apple",
  other: null,
};
const SCOPES: Record<ProviderKind, string> = {
  google: "openid email profile",
  // The ones Apple documents. Its token comes with them alone.
  apple: "name email",
  other: "openid email profile",
};

/** Apple only signs people in on a website with a domain or in an app of its store. */
export const appleIsPossible = (config: Pick<AppConfig, "DESKTOP_APP">) =>
  config.DESKTOP_APP !== "1";

/** The provider of the server's variables, if they are set. */
export function serverProvider(config: ProviderConfig): ProviderSetup | null {
  const settings = oidcSettingsFrom(config);
  if (settings === null || typeof settings.clientSecret !== "string") return null;
  const kind = brandOf(settings.issuer);
  return {
    id: SERVER_PROVIDER,
    kind,
    source: "server",
    issuer: settings.issuer,
    name: settings.name ?? BRAND_NAMES[kind],
    clientId: settings.clientId,
    scopes: settings.scopes,
    callbackPath: OIDC_CALLBACK_PATH,
    secret: { plain: settings.clientSecret },
  };
}

/** What is set up of a provider from the app or by the installation, also while it is off. */
export function settingsOfProvider(
  kind: ProviderKind,
  config: ProviderConfig,
  row: ProviderRow | undefined,
): ProviderSetup | null {
  const common = { id: kind, kind, scopes: SCOPES[kind], callbackPath: callbackPathOf(kind) };
  if (row?.clientId) {
    return {
      ...common,
      source: "app",
      issuer:
        kind === "google" ? GOOGLE_ISSUER : kind === "apple" ? APPLE_ISSUER : (row.issuer ?? ""),
      name: BRAND_NAMES[kind] ?? row.name,
      clientId: row.clientId,
      secret: { row },
    };
  }
  if (kind !== "google" || !config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) return null;
  return {
    ...common,
    source: "installation",
    issuer: GOOGLE_ISSUER,
    name: BRAND_NAMES.google,
    clientId: config.GOOGLE_CLIENT_ID,
    secret: { plain: config.GOOGLE_CLIENT_SECRET },
  };
}

/** The providers that are on, in the order their buttons go. */
export function activeProviders(
  config: ProviderConfig,
  rows: readonly ProviderRow[],
): ProviderSetup[] {
  const server = serverProvider(config);
  return PROVIDER_KINDS.flatMap((kind) => {
    if (server?.kind === kind) return [server];
    const row = rows.find((one) => one.kind === kind);
    if (row?.enabled === false || (kind === "apple" && !appleIsPossible(config))) return [];
    const setup = settingsOfProvider(kind, config, row);
    return setup === null ? [] : [setup];
  });
}

/** Opens what is kept of a provider and leaves it as the flow uses it. */
export async function openProviderSettings(
  setup: ProviderSetup,
  box: SecretBox,
): Promise<OidcSettings> {
  const { issuer, clientId, name, scopes, secret } = setup;
  const common = { issuer, clientId, name, scopes };
  if ("plain" in secret) return { ...common, clientSecret: secret.plain };
  const { row } = secret;
  const opened = await box.open(row.secretSealed ?? "", signInSecretContext(setup.kind));
  if (setup.kind !== "apple") return { ...common, clientSecret: opened };
  const apple = { clientId, teamId: row.teamId ?? "", keyId: row.keyId ?? "", privateKey: opened };
  return { ...common, clientSecret: () => signAppleSecret(apple) };
}

export const readProviderRows = (db: DatabaseExecutor): Promise<ProviderRow[]> =>
  db.select().from(signInProvider);

export interface ProviderRegistryDeps {
  config: ProviderConfig;
  db: DatabaseExecutor;
  box: SecretBox;
  logger: Logger;
  /** Builds the flow of a provider with its settings already open. */
  build: (setup: ProviderSetup, settings: OidcSettings) => Oidc;
}

/**
 * The providers that are on, each with its flow. The database says which ones on each question, so a
 * change holds at once in every instance; the flow of each is kept while nothing of it changes,
 * because it remembers the description of the provider.
 */
export function createProviderRegistry({ config, db, box, logger, build }: ProviderRegistryDeps) {
  const built = new Map<string, { version: string; oidc: Promise<Oidc> }>();

  async function flowOf(setup: ProviderSetup): Promise<SignInProvider | null> {
    const version = JSON.stringify(setup);
    let entry = built.get(setup.id);
    if (entry?.version !== version) {
      const oidc = openProviderSettings(setup, box).then((settings) => build(setup, settings));
      entry = { version, oidc };
      built.set(setup.id, entry);
    }
    try {
      const { id, kind, source, issuer, name, callbackPath } = setup;
      return { id, kind, source, issuer, name, callbackPath, oidc: await entry.oidc };
    } catch (error) {
      // What is kept does not open with the keys there are. The other ways in go on.
      built.delete(setup.id);
      logger.error("auth.provider_unreadable", { provider: setup.id, error });
      return null;
    }
  }

  return {
    async list(): Promise<SignInProvider[]> {
      const setups = activeProviders(config, await readProviderRows(db));
      const flows = await Promise.all(setups.map(flowOf));
      return flows.filter((flow) => flow !== null);
    },
  };
}
