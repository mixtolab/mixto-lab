/**
 * What is done with an identity the provider just confirmed when it was not to sign in (ADR 0383):
 * connecting it to the account of this session, accepting an invitation with it or starting the
 * first account. Only here is an account created with a provider, and only for whoever was already
 * going to have one.
 */
import { AppError, isAppError, type Logger } from "@mixto/core";
import type { Database } from "@mixto/db";
import { workspaceHref } from "@/lib/nav";
import { acceptInvitation } from "../invitations";
import { connectIdentity } from "./identities";
import type { FlowPurpose, OidcOutcome, OidcRejection, ProviderIdentity } from "./oidc";
import { type CallbackResult, loginErrorFor, withNotice } from "./oidc-http";
import type { PassesOf } from "./pass-cookies";
import type { AuthService } from "./service";
import { createUserWithIdentity, nameFromEmail } from "./users";

export interface PurposeDeps {
  db: Database;
  logger: Logger;
  service: Pick<AuthService, "startSession" | "readSession">;
  passes: PassesOf;
  /** Which provider answered. */
  provider: string;
}

type Finished = Omit<CallbackResult, "cookies"> & Partial<Pick<CallbackResult, "cookies">>;

const go = (location: string): Finished => ({ location, sessionCookies: [] });

async function connect(
  deps: PurposeDeps,
  purpose: Extract<FlowPurpose, { kind: "connect" }>,
  identity: ProviderIdentity,
  next: string,
  request: { headers: Headers; address: string | null },
): Promise<Finished> {
  const presented = await deps.service.readSession(request.headers);
  const own =
    presented?.current.session.id === purpose.sessionId &&
    presented.current.user.id === purpose.userId;
  if (!own) return go(withNotice(next, "connect", "failed"));
  const result = await connectIdentity(
    deps,
    { userId: purpose.userId, sessionId: purpose.sessionId, sessionToken: presented.token },
    identity,
    request.address,
  );
  if (result.ok) return go(next);
  deps.logger.warn("auth.provider_connect_rejected", { reason: result.reason });
  const notice = result.reason === "session_closed" ? "failed" : result.reason;
  return go(withNotice(next, "connect", notice));
}

async function accept(
  deps: PurposeDeps,
  token: string,
  identity: ProviderIdentity,
  next: string,
  headers: Headers,
): Promise<Finished> {
  try {
    const accepted = await acceptInvitation(deps.db, {
      token,
      signedInUserId: null,
      // The account is that of the invited email, also if the provider knows the person by another
      // one: whoever has the link is who was invited, the same as with a password.
      newAccount: (tx, email) =>
        createUserWithIdentity(tx, {
          email,
          name: nameFromEmail(identity.name, email),
          emailVerified: identity.emailVerified && identity.email === email,
          identity,
        }),
    });
    const started = await deps.service.startSession(accepted.userId, headers);
    return {
      location: workspaceHref(accepted.workspaceSlug),
      sessionCookies: started.responseHeaders.getSetCookie(),
    };
  } catch (error) {
    if (!isAppError(error)) throw error;
    const taken = error.code === "conflict" && error.details.field === "identity";
    // The link no longer serves or the account already exists: the page explains it on its own.
    return go(taken ? withNotice(next, "error", "oidc_taken") : next);
  }
}

async function startSetup(
  deps: PurposeDeps,
  identity: ProviderIdentity,
  next: string,
): Promise<Finished> {
  const { providerId, sub, email, name, emailVerified } = identity;
  if (email === null || !emailVerified) return go(withNotice(next, "error", "oidc_email"));
  const pass = { provider: deps.provider, providerId, sub, email, name };
  return { ...go(next), cookies: [await deps.passes.leave("setup", pass)] };
}

export async function finishPurpose(
  deps: PurposeDeps,
  outcome: Extract<OidcOutcome, { kind: "identified" }>,
  request: { headers: Headers; address: string | null },
): Promise<Finished> {
  const { purpose, identity, next } = outcome;
  switch (purpose.kind) {
    case "connect":
      return connect(deps, purpose, identity, next, request);
    case "invite":
      return accept(deps, purpose.token, identity, next, request.headers);
    case "setup":
      return startSetup(deps, identity, next);
    default:
      throw new AppError("internal", `Unknown purpose ${purpose satisfies never}`);
  }
}

/**
 * Where whoever left with a purpose goes back to when the provider did not confirm who they are.
 * Null: they had left to sign in.
 */
export function purposeFailedPath({
  purpose,
  next,
  reason,
}: {
  purpose?: FlowPurpose["kind"] | undefined;
  next: string;
  reason: OidcRejection;
}): string | null {
  if (purpose === undefined) return null;
  return purpose === "connect"
    ? withNotice(next, "connect", "failed")
    : withNotice(next, "error", loginErrorFor(reason));
}
