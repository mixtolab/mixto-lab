import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { buttonSecondary } from "@/components/state-panel";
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

/** Lo que el navegador dijo de sí mismo al abrir la sesión. Es texto ajeno: se acorta. */
const USER_AGENT_MAX = 200;

function Section({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: string | undefined;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="text-subtitle font-strong">{title}</h2>
        {intro ? <p className="text-body text-muted-foreground">{intro}</p> : null}
      </header>
      {children}
    </section>
  );
}

/**
 * La cuenta de quien tiene sesión (ADR 0060): sus datos, el idioma de la interfaz, cambiar la
 * contraseña y sus sesiones abiertas. Todo es de la persona que pide y de nadie más.
 *
 * Las sesiones se ven y se cierran solo si esta sesión volvió a identificarse hace poco (SA-15,
 * ADR 0117). Lo decide la base, dentro de `listOwnSessions`, y la acción de cerrar lo vuelve a
 * mirar. Si no, la sección muestra cómo volver a identificarse y nada de las sesiones.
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
  // Vuelve al espacio desde el que se llegó; solo a una ruta de esta misma app.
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
      // Con el token de la cookie de esta petición: la lista es para la sesión que lo sigue teniendo.
      { userId: current.user.id, sessionId: current.session.id, sessionToken: presented.token },
      now,
      sessionLimitsFrom(getConfig()),
    ),
    identificationOptions(db, current.user.id, oidc !== null),
  ]);
  // Tiempo relativo: no depende de la zona horaria, que fuera de un espacio no hay de dónde sacar.
  const when = (date: Date) => format.relative(date, now);
  const hasPassword = can.password;
  const minutes = REAUTH_WINDOW_MS / 60_000;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href={back}
          className="inline-flex h-control items-center gap-2 rounded-theme px-2 text-body hover:bg-accent hover:text-accent-foreground"
        >
          <ArrowLeft aria-hidden className="size-4" />
          <span>{t("back")}</span>
        </Link>
        {/* Salir es un envío normal a una ruta (ADR 0058). */}
        <form method="post" action={SIGN_OUT_PATH}>
          <button type="submit" className={buttonSecondary}>
            {tAuth("signOut")}
          </button>
        </form>
      </header>

      <h1 className="text-title font-strong">{t("title")}</h1>

      <Section title={t("profile.title")}>
        <dl className="grid max-w-md grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
          <dt className="text-muted-foreground">{t("profile.name")}</dt>
          <dd className="min-w-0 break-words">{current.user.name}</dd>
          <dt className="text-muted-foreground">{t("profile.email")}</dt>
          <dd className="min-w-0 break-all">{current.user.email}</dd>
        </dl>
      </Section>

      <Section title={t("locale.title")} intro={t("locale.intro")}>
        <LocalePicker />
      </Section>

      <Section title={t("password.title")} intro={hasPassword ? t("password.intro") : undefined}>
        {hasPassword ? (
          <PasswordForm action={changePasswordAction} passwordMin={PASSWORD_MIN_LENGTH} />
        ) : (
          <p className="max-w-xl text-body">{t("password.providerOnly")}</p>
        )}
      </Section>

      <Section title={t("sessions.title")} intro={t("sessions.intro")}>
        {view.ok ? (
          <SessionsForm
            action={closeSessionsAction}
            hasOthers={view.sessions.some((s) => !s.current)}
          >
            <ul className="divide-y rounded-theme border bg-surface text-surface-foreground">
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
                        <span className="inline-flex w-fit items-center rounded-theme border px-2 py-0.5 text-caption font-emphasis">
                          {t("sessions.current")}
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
              // Un envío normal a la ruta que empieza la entrada con el proveedor (ADR 0058). Le
              // pide al proveedor una identificación nueva y vuelve aquí, con esta misma sesión.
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
      </Section>
    </>
  );
}
