import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { IdentifyPanel } from "@/components/identify-panel";
import {
  SettingsGroup,
  SettingsLine,
  SettingsList,
  SettingsRow,
  SettingsSection,
} from "@/components/settings/section";
import { StatusChip } from "@/components/status-chip";
import { browserName } from "@/lib/browser-name";
import { getAppFormat } from "@/lib/server-format";
import { getPresentedSession, PASSWORD_MIN_LENGTH } from "@/server/auth";
import {
  identificationOptions,
  identifiedRecently,
  listOwnSessions,
  signInWaysOf,
} from "@/server/auth/account";
import { getSignInProviders } from "@/server/auth/instance";
import { LOGIN_PATH } from "@/server/auth/paths";
import { REAUTH_WINDOW_MS } from "@/server/auth/policy";
import { plainIssuer } from "@/server/auth/provider-kinds";
import { sessionLimitsFrom } from "@/server/auth/session-lifecycle";
import { getConfig } from "@/server/config";
import { getDb } from "@/server/db";
import { currentMode } from "@/server/preferences";
import {
  AccountIcon,
  CloseSessionButton,
  LanguagePicker,
  ModePicker,
  NameRow,
  PasswordRow,
  ProviderRow,
  SessionsForm,
} from "./account-forms";
import {
  changeNameAction,
  changePasswordAction,
  closeSessionsAction,
  createPasswordAction,
  disconnectProviderAction,
  identifyAction,
} from "./actions";

/**
 * What belongs to whoever has the session (ADR 0060, ADR 0382): the same three sections in the
 * Settings of each workspace and, for whoever is in none, on `/account`. `screen` is the path that
 * shows them. Everything belongs to the person asking and nobody else.
 */
interface SectionProps {
  screen: string;
}

async function presentedOrSignIn(screen: string) {
  const presented = await getPresentedSession();
  if (!presented) redirect(`${LOGIN_PATH}?next=${encodeURIComponent(screen)}`);
  return presented;
}

/** What the person comes back from a provider with, to the section they left from. */
const CONNECT_NOTICES = ["failed", "taken", "has_another"] as const;

/** Who the person is and what they sign in with. */
export async function AccountSection({
  screen,
  reauth,
  connect,
}: SectionProps & {
  /** What the address brings back from a provider. */
  reauth?: string | string[] | undefined;
  connect?: string | string[] | undefined;
}) {
  const presented = await presentedOrSignIn(screen);
  const { current } = presented;
  const db = getDb();
  const providers = await getSignInProviders();
  const [t, ways, can, identified] = await Promise.all([
    getTranslations("account"),
    signInWaysOf(db, current.user.id),
    identificationOptions(db, current.user.id, providers),
    identifiedRecently(db, {
      userId: current.user.id,
      sessionId: current.session.id,
      sessionToken: presented.token,
    }),
  ]);
  const linked = (issuer: string) => ways.issuers.includes(plainIssuer(issuer));
  const waysIn = providers.filter(({ issuer }) => linked(issuer)).length + (ways.password ? 1 : 0);
  const notice = CONNECT_NOTICES.find((one) => one === connect);
  // Changing what one signs in with asks for a recent identification, like the sessions (ADR 0117).
  const identify = identified ? null : (
    <IdentifyPanel
      intro={t("signIn.identifyIntro")}
      failed={reauth === "failed" ? t("signIn.identifyFailed") : null}
      none={t("signIn.identifyNone")}
      action={identifyAction.bind(null, screen)}
      password={can.password}
      providers={can.providers.map(({ id, kind, name }) => ({ id, kind, name }))}
      returnTo={screen}
    />
  );
  return (
    <SettingsSection title={t("title")}>
      <SettingsList>
        <NameRow name={current.user.name} action={changeNameAction.bind(null, screen)} />
        <SettingsRow icon={<AccountIcon name="mail" />} name={t("profile.email")}>
          {current.user.email}
        </SettingsRow>
      </SettingsList>
      <SettingsGroup title={t("signIn.title")}>
        {notice ? (
          <p
            role="alert"
            className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
          >
            {t(`signIn.notices.${notice}`)}
          </p>
        ) : null}
        <SettingsList label={t("signIn.title")}>
          {providers.map(({ id, kind, name, issuer }) => (
            <ProviderRow
              key={id}
              provider={{ id, kind, name }}
              connected={linked(issuer)}
              onlyWayIn={waysIn === 1 && linked(issuer)}
              screen={screen}
              identify={identify}
              disconnect={disconnectProviderAction.bind(null, screen, id)}
            />
          ))}
          <PasswordRow
            action={
              ways.password
                ? changePasswordAction.bind(null, screen)
                : createPasswordAction.bind(null, screen)
            }
            has={ways.password}
            identify={ways.password ? null : identify}
            passwordMin={PASSWORD_MIN_LENGTH}
          />
        </SettingsList>
      </SettingsGroup>
    </SettingsSection>
  );
}

/** How each person sees the app, in this browser only. */
export async function PreferencesSection() {
  const [t, tRoot, mode] = await Promise.all([
    getTranslations("account.preferences"),
    getTranslations(),
    currentMode(),
  ]);
  return (
    <SettingsSection title={t("title")} intro={t("intro")}>
      <SettingsGroup title={tRoot("locale.label")}>
        <div>
          <LanguagePicker />
        </div>
      </SettingsGroup>
      <SettingsGroup title={tRoot("mode.label")}>
        <div>
          <ModePicker mode={mode} />
        </div>
      </SettingsGroup>
    </SettingsSection>
  );
}

/**
 * What the browser said about itself on opening the session. It is someone else's text: it is
 * shortened.
 */
const USER_AGENT_MAX = 200;

/**
 * Where the account is open. Sessions are seen and closed only if this session identified again
 * recently (SA-15, ADR 0117). The database decides it, inside `listOwnSessions`, and the close
 * action looks at it again. If not, the section shows how to identify again and nothing of the
 * sessions, not even how many there are.
 */
export async function SessionsSection({
  screen,
  failed = false,
}: SectionProps & {
  /** The person comes back from a provider that did not confirm who they are. */
  failed?: boolean;
}) {
  const presented = await presentedOrSignIn(screen);
  const { current } = presented;
  const db = getDb();
  const now = new Date();
  const [t, format, view, can] = await Promise.all([
    getTranslations("account.sessions"),
    getAppFormat(null),
    listOwnSessions(
      db,
      // With the token of this request's cookie: the list is for the session that still has it.
      { userId: current.user.id, sessionId: current.session.id, sessionToken: presented.token },
      now,
      sessionLimitsFrom(getConfig()),
    ),
    getSignInProviders().then((all) => identificationOptions(db, current.user.id, all)),
  ]);
  // Relative time: it does not depend on the time zone, which outside a workspace there is nowhere
  // to take from.
  const when = (date: Date) => format.relative(date, now);

  if (!view.ok) {
    return (
      <SettingsSection title={t("title")} intro={t("intro")}>
        <IdentifyPanel
          intro={t("identifyIntro", { minutes: REAUTH_WINDOW_MS / 60_000 })}
          failed={failed ? t("identifyProviderFailed") : null}
          none={t("identifyNone")}
          action={identifyAction.bind(null, screen)}
          password={can.password}
          providers={can.providers.map(({ id, kind, name }) => ({ id, kind, name }))}
          returnTo={screen}
        />
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title={t("title")} intro={t("intro")}>
      <SessionsForm
        action={closeSessionsAction.bind(null, screen)}
        hasOthers={view.sessions.some((s) => !s.current)}
      >
        <SettingsList label={t("title")}>
          {view.sessions.map((s) => {
            const userAgent = s.userAgent?.slice(0, USER_AGENT_MAX) ?? null;
            const known = userAgent ? browserName(userAgent) : null;
            const started = when(s.startedAt);
            return (
              <li key={s.id} data-session={s.current ? "current" : "other"}>
                <SettingsLine
                  longName
                  icon={<AccountIcon name={known?.handheld ? "phone" : "computer"} />}
                  name={
                    <span className="line-clamp-2" title={userAgent ?? undefined}>
                      {known
                        ? known.browser && known.system
                          ? t("browserOn", { browser: known.browser, system: known.system })
                          : (known.browser ?? t("appOn", { system: known.system ?? "" }))
                        : (userAgent ?? t("unknownBrowser"))}
                    </span>
                  }
                  action={
                    s.current ? null : (
                      <CloseSessionButton
                        sessionId={s.id}
                        label={t("closeLabel", { when: started })}
                      />
                    )
                  }
                >
                  {s.current ? <StatusChip tone="success">{t("current")}</StatusChip> : null}
                  <span className="flex flex-wrap gap-x-3">
                    <span>{t("started", { when: started })}</span>
                    <span>{t("renewed", { when: when(s.renewedAt) })}</span>
                    {s.ipAddress ? <span>{t("address", { address: s.ipAddress })}</span> : null}
                  </span>
                </SettingsLine>
              </li>
            );
          })}
        </SettingsList>
      </SessionsForm>
      <p className="text-caption text-muted-foreground">{t("renewedHint")}</p>
    </SettingsSection>
  );
}
