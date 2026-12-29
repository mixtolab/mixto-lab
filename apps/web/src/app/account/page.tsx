import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { FormPanel } from "@/components/form-panel";
import { PageHeader } from "@/components/page-header";
import { buttonSecondary } from "@/components/state-panel";
import { StatusChip } from "@/components/status-chip";
import { getAppFormat } from "@/lib/server-format";
import { getPresentedSession, PASSWORD_MIN_LENGTH } from "@/server/auth";
import { identificationOptions, listOwnSessions } from "@/server/auth/account";
import { getOidc } from "@/server/auth/instance";
import {
  ACCOUNT_PATH,
  LOGIN_PATH,
  OIDC_START_PATH,
  SIGN_OUT_PATH,
  safeReturnPath,
} from "@/server/auth/paths";
import { REAUTH_WINDOW_MS } from "@/server/auth/policy";
import { sessionLimitsFrom } from "@/server/auth/session-lifecycle";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import {
  CloseSessionButton,
  IdentifyForm,
  LocalePicker,
  PasswordForm,
  SessionsForm,
} from "./account-forms";
import { changePasswordAction, closeSessionsAction, identifyAction } from "./actions";

export async function generateMetadata() {
  const t = await getTranslations("account");
  return { title: t("title") };
}

/**
 * What the browser said about itself on opening the session. It is someone else's text: it is
 * shortened.
 */
const USER_AGENT_MAX = 200;

/**
 * The account of whoever has a session (ADR 0060): their data, the interface language, changing the
 * password and their open sessions. Everything belongs to the person asking and nobody else.
 *
 * Sessions are seen and closed only if this session identified again recently (SA-15, ADR 0117).
 * The database decides it, inside `listOwnSessions`, and the close action looks at it again. If
 * not, the section shows how to identify again and nothing of the sessions.
 */
export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[]; reauth?: string | string[] }>;
}) {
  const presented = await getPresentedSession();
  if (!presented) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(ACCOUNT_PATH)}`);
  const { current } = presented;
  const { from, reauth } = await searchParams;
  // Goes back to the workspace one came from; only to a route of this same app.
  const back = safeReturnPath(typeof from === "string" ? from : undefined);
  const db = getDb();
  const now = new Date();
  const oidc = getOidc();
  const [t, tAuth, format, view, can] = await Promise.all([
    getTranslations("account"),
    getTranslations("auth"),
    getAppFormat(null),
    listOwnSessions(
      db,
      // With the token of this request's cookie: the list is for the session that still has it.
      { userId: current.user.id, sessionId: current.session.id, sessionToken: presented.token },
      now,
      sessionLimitsFrom(getConfig()),
    ),
    identificationOptions(db, current.user.id, oidc !== null),
  ]);
  // Relative time: it does not depend on the time zone, which outside a workspace there is nowhere
  // to take from.
  const when = (date: Date) => format.relative(date, now);
  const hasPassword = can.password;
  const minutes = REAUTH_WINDOW_MS / 60_000;

  return (
    <>
      <PageHeader
        back={{ href: back, label: t("back") }}
        title={t("title")}
        actions={
          // Signing out is a normal submission to a route (ADR 0058).
          <form method="post" action={SIGN_OUT_PATH}>
            <button type="submit" className={buttonSecondary}>
              {tAuth("signOut")}
            </button>
          </form>
        }
      />

      <FormPanel title={t("profile.title")}>
        <dl className="grid max-w-md grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
          <dt className="text-muted-foreground">{t("profile.name")}</dt>
          <dd className="min-w-0 break-words">{current.user.name}</dd>
          <dt className="text-muted-foreground">{t("profile.email")}</dt>
          <dd className="min-w-0 break-all">{current.user.email}</dd>
        </dl>
      </FormPanel>

      <FormPanel title={t("locale.title")} intro={t("locale.intro")}>
        <LocalePicker />
      </FormPanel>

      <FormPanel title={t("password.title")} intro={hasPassword ? t("password.intro") : undefined}>
        {hasPassword ? (
          <PasswordForm action={changePasswordAction} passwordMin={PASSWORD_MIN_LENGTH} />
        ) : (
          <p className="max-w-xl text-body">{t("password.providerOnly")}</p>
        )}
      </FormPanel>

      <FormPanel title={t("sessions.title")} intro={t("sessions.intro")}>
        {view.ok ? (
          <SessionsForm
            action={closeSessionsAction}
            hasOthers={view.sessions.some((s) => !s.current)}
          >
            <ul className="divide-y rounded-theme border">
              {view.sessions.map((s) => {
                const userAgent = s.userAgent?.slice(0, USER_AGENT_MAX) ?? null;
                const started = when(s.startedAt);
                return (
                  <li
                    key={s.id}
                    data-session={s.current ? "current" : "other"}
                    className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      {s.current ? (
                        <span>
                          <StatusChip tone="success">{t("sessions.current")}</StatusChip>
                        </span>
                      ) : null}
                      <p
                        className="line-clamp-2 text-body font-emphasis break-all"
                        title={userAgent ?? undefined}
                      >
                        {userAgent ?? t("sessions.unknownBrowser")}
                      </p>
                      <p className="flex flex-wrap gap-x-3 text-body text-muted-foreground">
                        <span>{t("sessions.started", { when: started })}</span>
                        <span>{t("sessions.renewed", { when: when(s.renewedAt) })}</span>
                      </p>
                      {s.ipAddress ? (
                        <p className="text-body break-all text-muted-foreground">
                          {t("sessions.address", { address: s.ipAddress })}
                        </p>
                      ) : null}
                    </div>
                    {s.current ? (
                      <p className="text-caption text-muted-foreground sm:max-w-48 sm:text-right">
                        {t("sessions.signOutHint")}
                      </p>
                    ) : (
                      <CloseSessionButton
                        sessionId={s.id}
                        label={t("sessions.closeLabel", { when: started })}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </SessionsForm>
        ) : (
          <div
            data-section="identify"
            className="flex flex-col gap-4 rounded-theme border bg-muted px-3 py-3 text-body"
          >
            <p>{t("sessions.identifyIntro", { minutes })}</p>
            {reauth === "failed" ? (
              <p
                role="alert"
                className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
              >
                {t("sessions.identifyProviderFailed")}
              </p>
            ) : null}
            {hasPassword ? <IdentifyForm action={identifyAction} /> : null}
            {can.provider && oidc ? (
              // A normal submission to the route that starts the sign-in with the provider (ADR
              // 0058). It asks the provider for a new identification and comes back here, with this
              // same session.
              <form method="post" action={OIDC_START_PATH}>
                <input type="hidden" name="purpose" value="reauth" />
                <input type="hidden" name="next" value={ACCOUNT_PATH} />
                <button type="submit" className={buttonSecondary}>
                  {oidc.name
                    ? t("sessions.identifyWithProvider", { name: oidc.name })
                    : t("sessions.identifyWithProviderGeneric")}
                </button>
              </form>
            ) : null}
            {!hasPassword && !(can.provider && oidc) ? <p>{t("sessions.identifyNone")}</p> : null}
          </div>
        )}
        {view.ok ? (
          <p className="text-caption text-muted-foreground">{t("sessions.renewedHint")}</p>
        ) : null}
      </FormPanel>
    </>
  );
}
