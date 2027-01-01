/**
 * Setting up what people sign in with, from the app (ADR 0383). It belongs to the installation and
 * only an owner changes it (`workspace.own`): whoever decides which provider is believed decides who
 * gets in. The keys are tried with the provider before they are saved, they are sealed like those of
 * the connections, and they are never returned, logged or audited.
 *
 * No change leaves its author without a way in, and a change that leaves others without theirs says
 * how many before it is made.
 */
import { isIP } from "node:net";
import { type Actor, AppError, assertCan, isIssuerUrl, type SecretBox } from "@mixto/core";
import {
  account,
  type Database,
  type DatabaseExecutor,
  recordAudit,
  signInProvider,
  signInSecretContext,
} from "@mixto/db";
import { eq, like } from "drizzle-orm";
import { readAppleKey, signAppleSecret } from "./auth/apple-secret";
import type { OidcSettings, ProviderFetch } from "./auth/oidc";
import { checkProvider, type ProviderProblem } from "./auth/provider-check";
import { callbackPathOf, type ProviderKind, plainIssuer } from "./auth/provider-kinds";
import {
  activeProviders,
  appleIsPossible,
  type ProviderConfig,
  type ProviderRow,
  type ProviderSetup,
  type ProviderSource,
  readProviderRows,
  serverProvider,
  settingsOfProvider,
} from "./auth/sign-in-providers";
import { CREDENTIAL_PROVIDER, OIDC_PROVIDER_PREFIX } from "./auth/users";

const TEXT_MAX = 300;
const NAME_MAX = 60;
const SECRET_MAX = 8_000;

/** Why a provider cannot be set up on this installation. */
export type ProviderImpediment =
  /** Apple does not sign people in on an app of outside its store. */
  | "desktop"
  /** Google and Apple only return people to a domain with https. */
  | "address";

/** What the screen shows of each one. Of its secret, only that there is one. */
export interface ProviderView {
  kind: ProviderKind;
  /** Null: it is not set up. */
  source: ProviderSource | null;
  on: boolean;
  impediment: ProviderImpediment | null;
  /** The address the provider has to have registered. */
  returnAddress: string;
  /** How many people have it among what they sign in with. */
  people: number;
  name: string | null;
  issuer: string | null;
  clientId: string | null;
  teamId: string | null;
  keyId: string | null;
}

type SettingsConfig = ProviderConfig & { APP_URL: string };

export interface SignInSettingsDeps {
  readonly db: Database;
  readonly box: SecretBox;
  readonly config: SettingsConfig;
  /** How a provider is reached to try its keys. The one whose address is typed goes guarded. */
  readonly reach: (kind: ProviderKind) => ProviderFetch;
}

const returnAddressOf = (kind: ProviderKind, config: SettingsConfig) =>
  new URL(callbackPathOf(kind), config.APP_URL).toString();

function impedimentOf(kind: ProviderKind, config: SettingsConfig): ProviderImpediment | null {
  if (kind === "other") return null;
  if (kind === "apple" && !appleIsPossible(config)) return "desktop";
  const { protocol, hostname } = new URL(config.APP_URL);
  // Google lets its clients return to this same machine; Apple does not.
  if (kind === "google" && (hostname === "localhost" || hostname === "127.0.0.1")) return null;
  const bare = hostname.replace(/^\[|\]$/g, "");
  return protocol === "https:" && isIP(bare) === 0 && bare.includes(".") ? null : "address";
}

interface Person {
  password: boolean;
  issuers: Set<string>;
}

/** What each person signs in with. It reads two columns of a table of a few rows per person. */
async function peopleOf(db: DatabaseExecutor): Promise<Map<string, Person>> {
  const rows = await db
    .select({
      userId: account.userId,
      providerId: account.providerId,
      password: account.password,
    })
    .from(account);
  const people = new Map<string, Person>();
  for (const row of rows) {
    const person = people.get(row.userId) ?? { password: false, issuers: new Set<string>() };
    if (row.providerId === CREDENTIAL_PROVIDER) person.password ||= Boolean(row.password);
    else if (row.providerId.startsWith(OIDC_PROVIDER_PREFIX)) {
      person.issuers.add(plainIssuer(row.providerId.slice(OIDC_PROVIDER_PREFIX.length)));
    }
    people.set(row.userId, person);
  }
  return people;
}

export async function listProviderSettings(
  db: DatabaseExecutor,
  config: SettingsConfig,
): Promise<ProviderView[]> {
  const [rows, linked] = await Promise.all([
    readProviderRows(db),
    db
      .selectDistinct({ userId: account.userId, providerId: account.providerId })
      .from(account)
      .where(like(account.providerId, `${OIDC_PROVIDER_PREFIX}%`)),
  ]);
  const active = activeProviders(config, rows);
  const server = serverProvider(config);
  return (["google", "apple", "other"] as const).map((kind): ProviderView => {
    const on = active.find((one) => one.kind === kind);
    const row = rows.find((one) => one.kind === kind);
    const known = server?.kind === kind ? server : settingsOfProvider(kind, config, row);
    const issuer = known?.issuer ?? null;
    return {
      kind,
      source: known?.source ?? null,
      on: on !== undefined,
      impediment: server?.kind === kind ? null : impedimentOf(kind, config),
      returnAddress: returnAddressOf(kind, config),
      people:
        issuer === null
          ? 0
          : new Set(
              linked
                .filter(
                  (one) =>
                    plainIssuer(one.providerId.slice(OIDC_PROVIDER_PREFIX.length)) ===
                    plainIssuer(issuer),
                )
                .map((one) => one.userId),
            ).size,
      name: known?.name ?? null,
      issuer,
      clientId: known?.source === "app" ? known.clientId : null,
      teamId: row?.teamId ?? null,
      keyId: row?.keyId ?? null,
    };
  });
}

/** What the form sends. An empty secret keeps the one there is, if it is for the same client. */
export interface ProviderInput {
  clientId: string;
  secret: string;
  teamId: string;
  keyId: string;
  issuer: string;
  name: string;
}

/** `form`: it is not the fault of anything that was typed. */
export type ProviderField = keyof ProviderInput | "form";

const invalid = (field: ProviderField, problem: string) =>
  new AppError("validation_failed", `Invalid ${field}: ${problem}`, {
    details: { field, problem },
  });

/** On which field each answer of the provider is explained. */
const FIELD_OF: Record<ProviderProblem, ProviderField> = {
  unreachable: "issuer",
  keys: "secret",
  return_address: "clientId",
};

function needed(value: string, field: ProviderField, max = TEXT_MAX): string {
  const text = value.trim();
  if (text === "") throw invalid(field, "required");
  if (text.length > max) throw invalid(field, "tooLong");
  return text;
}

/** An identity of before serves for the new setting: the provider gives each person the same name. */
function sameIdentities(kind: ProviderKind, before: ProviderRow, after: ProviderRow): boolean {
  if (kind === "google") return true;
  // Apple names each person for a team, not for everyone.
  if (kind === "apple") return before.teamId === after.teamId;
  return plainIssuer(before.issuer ?? "") === plainIssuer(after.issuer ?? "");
}

const auditView = (row: ProviderRow | undefined) =>
  row === undefined
    ? undefined
    : {
        kind: row.kind,
        enabled: row.enabled,
        clientId: row.clientId,
        teamId: row.teamId,
        keyId: row.keyId,
        issuer: row.issuer,
        name: row.name,
      };

/** People who are left without a way in, and whether the author is one of them. */
async function leftOut(
  db: DatabaseExecutor,
  actorUserId: string,
  lost: string,
  remaining: readonly ProviderSetup[],
): Promise<{ count: number; author: boolean }> {
  const issuers = new Set(remaining.map((one) => plainIssuer(one.issuer)));
  const out = [...(await peopleOf(db))].filter(
    ([, person]) =>
      !person.password &&
      person.issuers.has(plainIssuer(lost)) &&
      ![...person.issuers].some((issuer) => issuers.has(issuer)),
  );
  return { count: out.length, author: out.some(([userId]) => userId === actorUserId) };
}

export type ProviderChange =
  | { ok: true }
  /** It would leave these people without a way in: it is done only if that is said again. */
  | { ok: false; leavesOut: number };

/**
 * Makes a change and looks at who can still get in, in the same transaction: with a change of two
 * owners at once, the second one sees that of the first.
 */
async function change(
  deps: SignInSettingsDeps,
  actor: Actor,
  workspaceId: string,
  kind: ProviderKind,
  options: {
    confirmed: boolean;
    action: "sign_in_provider.changed" | "sign_in_provider.removed";
    detail?: Record<string, unknown>;
    leaves: (before: ProviderRow | undefined) => ProviderRow | null;
  },
): Promise<ProviderChange> {
  return deps.db.transaction(async (tx): Promise<ProviderChange> => {
    const rows = await tx.select().from(signInProvider).for("update");
    const before = rows.find((row) => row.kind === kind);
    const after = options.leaves(before);
    if (after === null && before === undefined) return { ok: true };
    const remaining = activeProviders(deps.config, [
      ...rows.filter((row) => row.kind !== kind),
      ...(after === null ? [] : [after]),
    ]);
    const was = activeProviders(deps.config, rows).find((one) => one.kind === kind);
    const replaced = before !== undefined && after !== null && !sameIdentities(kind, before, after);
    if (was !== undefined) {
      // With another team of Apple's the issuer is the same and nobody is recognized.
      const serving = replaced ? remaining.filter((one) => one.kind !== kind) : remaining;
      const out = await leftOut(tx, actor.userId, was.issuer, serving);
      if (out.author) {
        throw new AppError("conflict", "The author would be left without a way in", {
          details: { reason: "own_way_in" },
        });
      }
      if (out.count > 0 && !options.confirmed) return { ok: false, leavesOut: out.count };
    }
    if (after === null) {
      await tx.delete(signInProvider).where(eq(signInProvider.kind, kind));
    } else {
      const { kind: _kind, updatedAt: _at, ...values } = after;
      await tx
        .insert(signInProvider)
        .values({ kind, ...values })
        .onConflictDoUpdate({
          target: signInProvider.kind,
          set: { ...values, updatedAt: new Date() },
        });
    }
    await recordAudit(tx, {
      workspaceId,
      actorId: actor.userId,
      action: options.action,
      entityType: "sign_in_provider",
      entityId: kind,
      before: auditView(before),
      after: after === null ? undefined : { ...auditView(after), ...options.detail },
    });
    return { ok: true };
  });
}

function assertOwner(actor: Actor, workspaceId: string): void {
  assertCan(actor, "workspace.own", { type: "workspace", workspaceId });
}

/** What the server sets is changed there, and what this installation cannot have is not set up. */
function assertChangeable(kind: ProviderKind, config: SettingsConfig, settingUp: boolean): void {
  if (serverProvider(config)?.kind === kind || (settingUp && impedimentOf(kind, config) !== null)) {
    throw new AppError("conflict", "This provider is not set up from the app", {
      details: { reason: "provider_not_from_app" },
    });
  }
}

/** Tries the keys with the provider and, if they are good, saves them and turns it on. */
export async function saveProvider(
  deps: SignInSettingsDeps,
  actor: Actor,
  workspaceId: string,
  kind: ProviderKind,
  input: ProviderInput,
  confirmed: boolean,
): Promise<ProviderChange> {
  assertOwner(actor, workspaceId);
  assertChangeable(kind, deps.config, true);
  const issuer = kind === "other" ? needed(input.issuer, "issuer") : null;
  if (issuer !== null && !isIssuerUrl(issuer)) throw invalid("issuer", "issuerUrl");
  const name = kind === "other" ? needed(input.name, "name", NAME_MAX) : null;
  const clientId = needed(input.clientId, "clientId");
  const teamId = kind === "apple" ? needed(input.teamId, "teamId") : null;
  const keyId = kind === "apple" ? needed(input.keyId, "keyId") : null;
  const context = signInSecretContext(kind);

  const stored = (await readProviderRows(deps.db)).find((row) => row.kind === kind);
  let secret = input.secret.trim();
  const replaced = secret !== "";
  if (secret.length > SECRET_MAX) throw invalid("secret", "tooLong");
  if (!replaced) {
    // A key belongs to its client, and is never sent to another provider than its own.
    const same =
      stored?.clientId === clientId &&
      stored.keyId === keyId &&
      stored.teamId === teamId &&
      plainIssuer(stored.issuer ?? "") === plainIssuer(issuer ?? "");
    if (!same || stored?.secretSealed == null) throw invalid("secret", "required");
    secret = await deps.box.open(stored.secretSealed, context);
  }
  if (kind === "apple" && readAppleKey(secret) === null) throw invalid("secret", "appleKey");

  const secretSealed = replaced
    ? await deps.box.seal(secret, context)
    : (stored?.secretSealed as string);
  const row: ProviderRow = {
    kind,
    enabled: true,
    clientId,
    secretSealed,
    teamId,
    keyId,
    issuer,
    name,
    updatedAt: new Date(),
    updatedBy: actor.userId,
  };
  const setup = settingsOfProvider(kind, deps.config, row);
  if (setup === null) throw new Error("a provider with its keys has settings");
  const settings: OidcSettings = {
    issuer: setup.issuer,
    clientId,
    name: setup.name,
    scopes: setup.scopes,
    clientSecret:
      kind === "apple"
        ? () =>
            signAppleSecret({
              clientId,
              teamId: teamId ?? "",
              keyId: keyId ?? "",
              privateKey: secret,
            })
        : secret,
  };
  const problem = await checkProvider(
    settings,
    returnAddressOf(kind, deps.config),
    deps.reach(kind),
  );
  if (problem !== null) {
    // Google and Apple have no address to correct.
    const field = problem === "unreachable" && kind !== "other" ? "form" : FIELD_OF[problem];
    throw invalid(field, `provider_${problem}`);
  }
  return change(deps, actor, workspaceId, kind, {
    confirmed,
    action: "sign_in_provider.changed",
    detail: { secretReplaced: replaced },
    leaves: () => row,
  });
}

/** Turns a provider on or off without forgetting its keys. */
export async function setProviderEnabled(
  deps: SignInSettingsDeps,
  actor: Actor,
  workspaceId: string,
  kind: ProviderKind,
  enabled: boolean,
  confirmed: boolean,
): Promise<ProviderChange> {
  assertOwner(actor, workspaceId);
  assertChangeable(kind, deps.config, enabled);
  return change(deps, actor, workspaceId, kind, {
    confirmed,
    action: "sign_in_provider.changed",
    leaves: (before) => {
      if (before !== undefined) {
        return { ...before, enabled, updatedAt: new Date(), updatedBy: actor.userId };
      }
      // The client of the installation has no row until somebody turns it off.
      if (kind !== "google" || !deps.config.GOOGLE_CLIENT_ID) {
        throw new AppError("not_found", "Provider not set up");
      }
      return {
        kind,
        enabled,
        clientId: null,
        secretSealed: null,
        teamId: null,
        keyId: null,
        issuer: null,
        name: null,
        updatedAt: new Date(),
        updatedBy: actor.userId,
      };
    },
  });
}

/**
 * Forgets a provider that is off: what was kept of it, its secret included, is deleted. Turning it
 * off is where it is seen who is left out, so here nobody is.
 */
export async function removeProvider(
  deps: SignInSettingsDeps,
  actor: Actor,
  workspaceId: string,
  kind: ProviderKind,
): Promise<void> {
  assertOwner(actor, workspaceId);
  assertChangeable(kind, deps.config, false);
  await change(deps, actor, workspaceId, kind, {
    confirmed: true,
    action: "sign_in_provider.removed",
    leaves: (before) => {
      if (before?.enabled) {
        throw new AppError("conflict", "The provider is on", {
          details: { reason: "provider_on" },
        });
      }
      return null;
    },
  });
}
