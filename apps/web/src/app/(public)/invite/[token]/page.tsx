import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ProviderButtons } from "@/components/sign-in/provider-buttons";
import { buttonPrimary, StatePanel } from "@/components/state-panel";
import { getSession, PASSWORD_MIN_LENGTH } from "@/server/auth";
import { getSignInProviders } from "@/server/auth/instance";
import { isLoginError } from "@/server/auth/oidc-http";
import { invitePath, LOGIN_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { findInvitationByToken } from "@/server/invitations";
import { TOKEN_REFERRER_POLICY } from "@/server/security-headers";
import { AcceptForm } from "./accept-form";
import { acceptInvitationAction } from "./actions";
import { RoleIntro } from "./role-intro";

export const metadata: Metadata = {
  // The address of this page carries the token: it is not passed to any other site or indexed.
  // `proxy.ts` sets the same in the response headers (ADR 0058).
  referrer: TOKEN_REFERRER_POLICY,
  robots: { index: false, follow: false },
};

/**
 * Accept an invitation. Without an account with that email, it is created here, with a provider or
 * with a password (ADR 0383); with an account, one has to sign in with it first. An expired, used or
 * cancelled link shows that it no longer serves.
 */
export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const [{ token }, { error }] = await Promise.all([params, searchParams]);
  const [t, signIn, invitation, current] = await Promise.all([
    getTranslations("invite"),
    getTranslations("auth.signIn"),
    findInvitationByToken(getDb(), token),
    getSession(),
  ]);
  if (!invitation) {
    return <StatePanel align="start" title={t("invalidTitle")} body={t("invalidBody")} />;
  }

  const action = acceptInvitationAction.bind(null, token);
  const signedInAs = current?.user.email ?? null;

  let body: React.ReactNode;
  if (signedInAs && signedInAs !== invitation.email) {
    body = <p className="text-body">{t("wrongAccount", { email: signedInAs })}</p>;
  } else if (invitation.hasAccount && !signedInAs) {
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-body">{t("signInFirst", { email: invitation.email })}</p>
        <Link
          href={`${LOGIN_PATH}?next=${encodeURIComponent(invitePath(token))}`}
          className={buttonPrimary}
        >
          {t("signIn")}
        </Link>
      </div>
    );
  } else if (signedInAs) {
    body = <AcceptForm action={action} newAccount={null} passwordMin={PASSWORD_MIN_LENGTH} />;
  } else {
    const providers = await getSignInProviders();
    body = (
      <>
        <ProviderButtons
          providers={providers.map(({ id, kind, name }) => ({ id, kind, name }))}
          fields={{ purpose: "invite", token }}
          or={t("or")}
        />
        <AcceptForm
          action={action}
          newAccount={{ email: invitation.email }}
          passwordMin={PASSWORD_MIN_LENGTH}
        />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h1 className="text-heading font-strong">
          {t("title", { inviter: invitation.inviterName, workspace: invitation.workspaceName })}
        </h1>
        <p className="text-body text-muted-foreground">
          <RoleIntro role={invitation.role} />
        </p>
      </header>
      {isLoginError(error) ? (
        <p
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {signIn(`errors.${error}`)}
        </p>
      ) : null}
      {body}
    </div>
  );
}
