/**
 * The accounts from elsewhere a person signs in with (ADR 0383): adding one and removing it, from
 * their own account. Both ask that the session identified itself again recently (ADR 0117): with one
 * more way in, whoever had a copied cookie would stay inside for good.
 */
import { account, user } from "@mixto/db";
import { and, eq, inArray, or } from "drizzle-orm";
import {
  type AccountDeps,
  auditOwnAccount,
  type SessionRef,
  signInWaysOf,
  standingOf,
} from "./account";
import { plainIssuer } from "./provider-kinds";
import { closeSessions, type LinkedIdentity, lockSessionsOf, OIDC_PROVIDER_PREFIX } from "./users";

const issuerOf = (providerId: string) => plainIssuer(providerId.slice(OIDC_PROVIDER_PREFIX.length));

/** The name an issuer is linked under. It is kept as the provider writes it, with its slash or not. */
const ofIssuer = (issuer: string) =>
  inArray(account.providerId, [
    `${OIDC_PROVIDER_PREFIX}${plainIssuer(issuer)}`,
    `${OIDC_PROVIDER_PREFIX}${plainIssuer(issuer)}/`,
  ]);

export type ConnectResult =
  | { ok: true }
  /** That account already signs in as somebody else here. */
  | { ok: false; reason: "taken" }
  /** This person already has another one of the same provider: first that one is removed. */
  | { ok: false; reason: "has_another" }
  | { ok: false; reason: "session_closed" };

/**
 * Links the identity the provider just confirmed with the person of this session. Having identified
 * recently is asked on leaving for the provider (the start route); here, that the session that left
 * is the one that comes back and is still open.
 */
export async function connectIdentity(
  deps: AccountDeps,
  who: SessionRef,
  identity: LinkedIdentity,
  address: string | null,
): Promise<ConnectResult> {
  return deps.db.transaction(async (tx): Promise<ConnectResult> => {
    if (!(await lockSessionsOf(tx, who.userId)).includes(who.sessionId)) {
      return { ok: false, reason: "session_closed" };
    }
    if ((await standingOf(tx, who)) === "gone") return { ok: false, reason: "session_closed" };
    const linked = await tx
      .select({ userId: account.userId, sub: account.accountId })
      .from(account)
      .where(
        and(
          eq(account.providerId, identity.providerId),
          or(eq(account.accountId, identity.sub), eq(account.userId, who.userId)),
        ),
      );
    const same = linked.find((row) => row.sub === identity.sub);
    if (same) return same.userId === who.userId ? { ok: true } : { ok: false, reason: "taken" };
    if (linked.length > 0) return { ok: false, reason: "has_another" };
    const added = await tx
      .insert(account)
      .values({
        userId: who.userId,
        providerId: identity.providerId,
        accountId: identity.sub,
      })
      .onConflictDoNothing({ target: [account.providerId, account.accountId] })
      .returning({ id: account.id });
    if (added.length === 0) return { ok: false, reason: "taken" };
    await auditOwnAccount(tx, who.userId, "account.provider_connected", {
      after: { provider: issuerOf(identity.providerId) },
      address,
    });
    return { ok: true };
  });
}

export type DisconnectResult =
  | { ok: true; sessionsClosed: number }
  /** It is the only way in this person has left. */
  | { ok: false; reason: "only_way_in" }
  | { ok: false; reason: "identify_first" }
  | { ok: false; reason: "session_closed" };

/**
 * Removes a provider from the account and closes the other sessions: one of them may have been opened
 * with what is being removed. It never leaves the person without a way in: what counts is a password
 * or another provider the installation still has (`active`, their issuers).
 */
export async function disconnectProvider(
  deps: AccountDeps,
  who: SessionRef,
  issuer: string,
  active: readonly string[],
  address: string | null,
): Promise<DisconnectResult> {
  return deps.db.transaction(async (tx): Promise<DisconnectResult> => {
    // Two removals at once would each leave the other as the way in: the person's row goes first.
    await tx.select({ id: user.id }).from(user).where(eq(user.id, who.userId)).for("no key update");
    if (!(await lockSessionsOf(tx, who.userId)).includes(who.sessionId)) {
      return { ok: false, reason: "session_closed" };
    }
    const standing = await standingOf(tx, who);
    if (standing === "gone") return { ok: false, reason: "session_closed" };
    if (standing === "not_identified") return { ok: false, reason: "identify_first" };
    const ways = await signInWaysOf(tx, who.userId);
    const removed = plainIssuer(issuer);
    if (!ways.issuers.includes(removed)) return { ok: true, sessionsClosed: 0 };
    const others = active.map(plainIssuer).filter((one) => one !== removed);
    if (!ways.password && !ways.issuers.some((one) => others.includes(one))) {
      return { ok: false, reason: "only_way_in" };
    }
    await tx.delete(account).where(and(eq(account.userId, who.userId), ofIssuer(issuer)));
    const sessionsClosed = await closeSessions(tx, who.userId, { keep: who.sessionId });
    await auditOwnAccount(tx, who.userId, "account.provider_removed", {
      after: { provider: removed, sessionsClosed },
      address,
    });
    return { ok: true, sessionsClosed };
  });
}
