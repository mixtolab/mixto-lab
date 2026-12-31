import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonPrimary, StatePanel } from "@/components/state-panel";
import { getSession, PASSWORD_MIN_LENGTH } from "@/server/auth";
import { LOGIN_PATH } from "@/server/auth/paths";
import { getDb } from "@/server/db";
import { findInvitationByToken } from "@/server/invitations";
import { AcceptForm } from "./accept-form";
import { acceptInvitationAction } from "./actions";
import { RoleName } from "./role-name";

export const metadata: Metadata = {
  // The address of this page carries the token: it is not passed to any other site or indexed.
  // `proxy.ts` sets the same in the response headers (ADR 0058).
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Accept an invitation. Without an account with that email, it is created here; with an account,
 * one has to sign in with it first. An expired, used or cancelled link shows that it no longer
 * serves.
 */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [t, invitation, current] = await Promise.all([
    getTranslations("invite"),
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
        <p className="text-body">{t("signInFirst")}</p>
        <Link
          href={`${LOGIN_PATH}?next=${encodeURIComponent(`/invite/${token}`)}`}
          className={buttonPrimary}
        >
          {t("signIn")}
        </Link>
      </div>
    );
  } else {
    body = (
      <AcceptForm
        action={action}
        newAccount={!invitation.hasAccount}
        passwordMin={PASSWORD_MIN_LENGTH}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-heading font-strong">
          {t("title", { workspace: invitation.workspaceName })}
        </h1>
        <p className="text-body text-muted-foreground">
          <RoleName role={invitation.role} email={invitation.email} />
        </p>
      </header>
      {body}
    </div>
  );
}
