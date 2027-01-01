/**
 * An installation for the tests of its identity providers (ADR 0383): a real database, a person who
 * owns it, and made-up Google, Apple and one more, which answer on this machine.
 */
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import {
  type Actor,
  createLogger,
  createSecretBox,
  OWNER_ROLE,
  type SecretBox,
  secretKeyringFrom,
} from "@mixto/core";
import { account, type Database } from "@mixto/db";
import { eq, like } from "drizzle-orm";
import type { ProviderInput, SignInSettingsDeps } from "../../sign-in-settings";
import { saveProvider } from "../../sign-in-settings";
import { addMember, insertWorkspace } from "../../test-helpers";
import { createAuth } from "../auth";
import { createFlowBox } from "../flow-box";
import { createOidc, type Oidc, type OidcOutcome, type ProviderFetch } from "../oidc";
import { finishOidcCallback } from "../oidc-http";
import { createPasses } from "../pass-cookies";
import type { OidcLimits } from "../policy";
import { APPLE_ISSUER, type ProviderKind } from "../provider-kinds";
import { finishPurpose, purposeFailedPath } from "../provider-purposes";
import { createSecurityLog } from "../security-log";
import { createAuthService } from "../service";
import { createProviderRegistry, type SignInProvider } from "../sign-in-providers";
import { createUserWithPassword } from "../users";
import { type FakePerson, type FakeProvider, startFakeOidcProvider } from "./fake-oidc-provider";

export const APP_URL = "https://bi.ejemplo.test";
export const PASSWORD = "una clave bien larga 1";
export const APPLE = { clientId: "test.ejemplo.bi", teamId: "EQUIPO1234", keyId: "LLAVE12345" };

const LIMITS: OidcLimits = {
  perFlow: 1000,
  perAddress: 1000,
  global: 10_000,
  startPerAddress: 1000,
};

const appleKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
/** What the `.p8` file of Apple has inside. */
export const APPLE_KEY = appleKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

/** The check Apple does of the secret: who signs it, for what and until when. */
function appleTakes(secret: string): boolean {
  const [head = "", body = "", signature = ""] = secret.split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  const good = verify(
    "sha256",
    Buffer.from(`${head}.${body}`),
    { key: appleKeys.publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  const { alg, kid } = read(head);
  const { iss, sub, aud, iat, exp } = read(body);
  const now = Date.now() / 1000;
  return (
    good &&
    alg === "ES256" &&
    kid === APPLE.keyId &&
    iss === APPLE.teamId &&
    sub === APPLE.clientId &&
    aud === APPLE_ISSUER &&
    iat <= now + 1 &&
    exp > now &&
    exp - iat <= 15_777_000
  );
}

export interface FakeProviders {
  google: FakeProvider;
  apple: FakeProvider;
  other: FakeProvider;
}

export async function startFakeProviders(): Promise<FakeProviders> {
  const back = (kind: ProviderKind) => [`${APP_URL}/api/auth/oidc/callback/${kind}`];
  const [google, apple, other] = await Promise.all([
    startFakeOidcProvider({
      brand: "google",
      clientId: "mixto.apps.ejemplo.test",
      returnAddresses: back("google"),
    }),
    startFakeOidcProvider({
      brand: "apple",
      clientId: APPLE.clientId,
      secretOk: appleTakes,
      returnAddresses: back("apple"),
    }),
    startFakeOidcProvider({ returnAddresses: back("other") }),
  ]);
  return { google, apple, other };
}

export const newBox = (): SecretBox =>
  createSecretBox({
    keyring: secretKeyringFrom(`k1:${randomBytes(32).toString("base64")}`, undefined),
    purpose: "stored-secrets",
  });

export const NO_PROVIDER_CONFIG: SignInSettingsDeps["config"] = {
  APP_URL,
  OIDC_ISSUER: undefined,
  OIDC_CLIENT_ID: undefined,
  OIDC_CLIENT_SECRET: undefined,
  OIDC_NAME: undefined,
  OIDC_SCOPES: "openid email profile",
  GOOGLE_CLIENT_ID: undefined,
  GOOGLE_CLIENT_SECRET: undefined,
  DESKTOP_APP: "0",
};

/** The good keys of each one, as the form sends them. */
export function keysOf(fakes: FakeProviders, kind: ProviderKind): ProviderInput {
  const none = { clientId: "", secret: "", teamId: "", keyId: "", issuer: "", name: "" };
  if (kind === "apple") return { ...none, ...APPLE, secret: APPLE_KEY };
  const { clientId, clientSecret, issuer } = fakes[kind];
  const own = { ...none, clientId, secret: clientSecret };
  return kind === "google" ? own : { ...own, issuer, name: "Identidad Ejemplo" };
}

export interface Installation {
  db: Database;
  owner: Actor & { email: string };
  workspaceId: string;
  deps: SignInSettingsDeps;
  logs: string[];
  /** Sets a provider up the way its screen does. */
  setUp(kind: ProviderKind): Promise<void>;
  providers(): Promise<SignInProvider[]>;
  provider(id: string): Promise<SignInProvider>;
  /** Goes to the provider and comes back as `person`. */
  arrive(
    id: string,
    person: FakePerson,
    options?: Parameters<Oidc["begin"]>[1] & { next?: string; name?: string },
  ): Promise<OidcOutcome>;
  /** The same, with what the route does on the return. */
  finish(
    id: string,
    person: FakePerson,
    options?: Parameters<Oidc["begin"]>[1] & { next?: string; headers?: Headers },
  ): ReturnType<typeof finishOidcCallback>;
  service: ReturnType<typeof createAuthService>;
  passes: ReturnType<typeof createPasses>;
  identitiesOf(userId: string): Promise<string[]>;
}

export async function installation(
  db: Database,
  fakes: FakeProviders,
  config: Partial<SignInSettingsDeps["config"]> = {},
): Promise<Installation> {
  const logs: string[] = [];
  const logger = createLogger({ level: "debug", sink: (line) => logs.push(line) });
  const suffix = randomBytes(4).toString("hex");
  const workspaceId = await insertWorkspace(db, `huerto-${suffix}`, "XTS");
  const person = await createUserWithPassword(db, {
    email: `ana-${suffix}@ejemplo.test`,
    name: "Ana Prueba",
    password: PASSWORD,
  });
  const owner = {
    ...(await addMember(db, workspaceId, person.id, OWNER_ROLE)),
    email: person.email,
  };
  const reach = (kind: ProviderKind): ProviderFetch => fakes[kind].reach;
  const deps: SignInSettingsDeps = {
    db,
    box: newBox(),
    config: { ...NO_PROVIDER_CONFIG, ...config },
    reach,
  };
  const flowBox = createFlowBox("s".repeat(40));
  const securityLog = createSecurityLog({ logger, timers: false });
  const registry = createProviderRegistry({
    config: deps.config,
    db,
    box: deps.box,
    logger,
    build: ({ id, kind, callbackPath }, settings) =>
      createOidc({
        db,
        settings,
        id,
        callbackPath,
        reach: reach(kind),
        appUrl: deps.config.APP_URL,
        flowBox,
        logger,
        limits: LIMITS,
        trackAddress: false,
        discoveryRetryMs: 30_000,
        securityLog,
      }),
  });
  const authConfig = {
    APP_URL: deps.config.APP_URL,
    AUTH_SECRET: "s".repeat(40),
    CLIENT_IP_HEADER: undefined,
    TRUSTED_PROXIES: [],
  };
  const service = createAuthService(createAuth({ db, config: authConfig, logger }), db);
  const passes = createPasses(flowBox, { secure: true });
  const provider = async (id: string) => {
    const found = (await registry.list()).find((one) => one.id === id);
    if (!found) throw new Error(`${id} is not on`);
    return found;
  };
  const travel = async (
    id: string,
    who: FakePerson,
    { next = "/", ...options }: Parameters<Oidc["begin"]>[1] & { next?: string } = {},
  ) => {
    const { oidc, kind } = await provider(id);
    const started = await oidc.begin(next, options);
    const back = fakes[kind].authorize(started.redirectTo, who);
    return { oidc, flowCookie: started.flowCookie, params: back.searchParams };
  };
  return {
    db,
    owner,
    workspaceId,
    deps,
    logs,
    service,
    passes,
    provider,
    providers: () => registry.list(),
    async setUp(kind) {
      const saved = await saveProvider(deps, owner, workspaceId, kind, keysOf(fakes, kind), false);
      if (!saved.ok) throw new Error("setting up a provider leaves nobody out");
    },
    async arrive(id, who, { name, ...options } = {}) {
      const { oidc, ...back } = await travel(id, who, options);
      return oidc.complete({ ...back, request: {}, ...(name ? { name } : {}) });
    },
    async finish(id, who, { headers = new Headers(), ...options } = {}) {
      const { oidc, ...back } = await travel(id, who, options);
      const from = { headers, address: null };
      return finishOidcCallback(
        {
          oidc,
          service,
          secure: true,
          leaveStranger: (email) => passes.leave("stranger", { provider: id, email }),
          purposes: {
            failedPath: purposeFailedPath,
            finish: (outcome) =>
              finishPurpose({ db, logger, service, passes, provider: id }, outcome, from),
          },
        },
        { ...back, ...from },
      );
    },
    async identitiesOf(userId) {
      const rows = await db
        .select({ providerId: account.providerId, userId: account.userId })
        .from(account)
        .where(like(account.providerId, "oidc:%"));
      return rows.filter((row) => row.userId === userId).map((row) => row.providerId);
    },
  };
}

/** Leaves a person signing in only with their provider, as whoever accepted an invitation that way. */
export async function withoutPassword(db: Database, userId: string): Promise<void> {
  await db.update(account).set({ password: null }).where(eq(account.userId, userId));
}
