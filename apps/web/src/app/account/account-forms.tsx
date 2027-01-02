"use client";

import { buttonClass } from "@mixto/ui";
import { KeyRound, Mail, Monitor, Moon, Smartphone, Sun, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import {
  type ReactNode,
  useActionState,
  useEffect,
  useOptimistic,
  useState,
  useTransition,
} from "react";
import { useFormStatus } from "react-dom";
import { setLocaleAction, setModeAction } from "@/app/actions/preferences";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { PasswordInput } from "@/components/forms/password-input";
import { OpenRow } from "@/components/settings/open-row";
import { SettingsRow } from "@/components/settings/section";
import type { ProviderChoice } from "@/components/sign-in/provider-buttons";
import { ProviderMark } from "@/components/sign-in/provider-mark";
import { buttonDanger, buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { Segmented } from "@/components/workbench/segmented";
import { LOCALES, type Locale } from "@/i18n/locales";
import { MODES, type Mode } from "@/lib/mode";
import { OIDC_START_PATH } from "@/server/auth/paths";
import type {
  DisconnectState,
  IdentifyState,
  NameState,
  PasswordState,
  SessionsState,
} from "./types";

type Action<S> = (state: S, form: FormData) => Promise<S>;

/**
 * The icons of the account. They are drawn here and not in the sections: one written on the server
 * can arrive in parts, with an inline style that the content policy blocks (ADR 0147).
 */
const ICONS = {
  mail: Mail,
  password: KeyRound,
  computer: Monitor,
  phone: Smartphone,
} as const;

export function AccountIcon({ name }: { name: keyof typeof ICONS }) {
  const Icon = ICONS[name];
  return <Icon aria-hidden className="size-4.5" />;
}

/** The name the others see, changed in its own row. */
export function NameRow({ name, action }: { name: string; action: Action<NameState> }) {
  const t = useTranslations("account");
  const forms = useTranslations("forms");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state.saved !== undefined) setOpen(false);
  }, [state]);
  return (
    <OpenRow
      icon={<UserRound aria-hidden className="size-4.5" />}
      name={t("profile.name")}
      value={name}
      open={open}
      onOpenChange={setOpen}
    >
      <form action={formAction} className="flex max-w-sm flex-col gap-3.5" noValidate>
        <FormError error={state.errors.form} />
        <Field
          id="account-name"
          label={t("profile.yourName")}
          hint={t("profile.nameHint")}
          error={state.errors.name}
        >
          <input
            id="account-name"
            name="name"
            defaultValue={name}
            required
            autoComplete="name"
            className={inputClass}
            {...describedBy("account-name", state.errors.name, t("profile.nameHint"))}
          />
        </Field>
        <div>
          <button type="submit" disabled={pending} className={buttonPrimary}>
            {pending ? forms("saving") : forms("save")}
          </button>
        </div>
      </form>
    </OpenRow>
  );
}

/**
 * The password, in its own row: to change it, first the current one and then the new one; whoever
 * signs in only with a provider creates it, once they have identified again. Passwords never come
 * back from the action: the form is left empty.
 */
export function PasswordRow({
  action,
  has,
  identify,
  passwordMin,
}: {
  action: Action<PasswordState>;
  /** The account has a password here. */
  has: boolean;
  /** What to ask for before creating one; null if there is no need. */
  identify: ReactNode;
  passwordMin: number;
}) {
  const t = useTranslations("account.password");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state.sessionsClosed !== undefined || state.created) setOpen(false);
  }, [state]);
  const errors = state.errors;
  const hint = t(has ? "newHint" : "createHint", { min: passwordMin });
  const said = open
    ? null
    : state.sessionsClosed !== undefined
      ? t("done", { count: state.sessionsClosed })
      : state.created
        ? t("created")
        : null;
  return (
    <OpenRow
      icon={<KeyRound aria-hidden className="size-4.5" />}
      name={t("title")}
      value={said ? <span role="status">{said}</span> : t(has ? "set" : "none")}
      {...(has ? {} : { label: t("create") })}
      open={open}
      onOpenChange={setOpen}
    >
      {identify ?? (
        <form action={formAction} className="flex max-w-sm flex-col gap-3.5" noValidate>
          <FormError error={errors.form} />
          {state.blockedMinutes !== undefined ? (
            <p
              role="alert"
              className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
            >
              {t("blocked", { minutes: state.blockedMinutes })}
            </p>
          ) : null}
          {has ? (
            <Field id="account-current" label={t("current")} error={errors.currentPassword}>
              <PasswordInput
                id="account-current"
                name="currentPassword"
                required
                autoComplete="current-password"
                {...describedBy("account-current", errors.currentPassword)}
              />
            </Field>
          ) : null}
          <Field id="account-new" label={t("new")} hint={hint} error={errors.password}>
            <PasswordInput
              id="account-new"
              name="password"
              required
              minLength={passwordMin}
              autoComplete="new-password"
              {...describedBy("account-new", errors.password, hint)}
            />
          </Field>
          <div>
            <button type="submit" disabled={pending} className={buttonPrimary}>
              {pending ? t("submitting") : t(has ? "submit" : "createSubmit")}
            </button>
          </div>
        </form>
      )}
    </OpenRow>
  );
}

/**
 * One of the providers of the installation, in what the person signs in with (ADR 0383): to connect
 * it or to remove it. Whoever has identified again a moment ago connects it with one press.
 */
export function ProviderRow({
  provider: { id, kind, name },
  connected,
  onlyWayIn,
  screen,
  identify,
  disconnect,
}: {
  provider: ProviderChoice;
  connected: boolean;
  /** Without it the person could not come back in. */
  onlyWayIn: boolean;
  screen: string;
  /** What to ask for before changing it; null if there is no need. */
  identify: ReactNode;
  disconnect: Action<DisconnectState>;
}) {
  const t = useTranslations("account.signIn");
  const [state, formAction, pending] = useActionState(disconnect, {});
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (state.sessionsClosed !== undefined) setOpen(false);
  }, [state]);
  const title = name ?? t("provider");
  const connect = (
    // A normal submission to the route that goes to the provider (ADR 0058).
    <form method="post" action={OIDC_START_PATH}>
      <input type="hidden" name="purpose" value="connect" />
      <input type="hidden" name="next" value={screen} />
      <button
        type="submit"
        name="provider"
        value={id}
        aria-label={t("connectLabel", { name: title })}
        className={`${buttonClass("secondary", "small")} max-md:h-touch`}
      >
        {t("connect")}
      </button>
    </form>
  );
  if (!connected && identify === null && !open) {
    return (
      <SettingsRow icon={<ProviderMark kind={kind} />} name={title} action={connect}>
        {state.sessionsClosed === undefined ? (
          t("unlinked")
        ) : (
          <span role="status">{t("removed", { count: state.sessionsClosed })}</span>
        )}
      </SettingsRow>
    );
  }
  const error = state.error ?? (onlyWayIn ? "only_way_in" : null);
  return (
    <OpenRow
      icon={<ProviderMark kind={kind} />}
      name={title}
      value={t(connected ? "linked" : "unlinked")}
      label={t(connected ? "remove" : "connect")}
      open={open}
      onOpenChange={setOpen}
    >
      {connected && onlyWayIn ? (
        <p className="text-body">{t("onlyWayIn")}</p>
      ) : (
        (identify ??
        (connected ? (
          <form action={formAction} className="flex flex-col items-start gap-3">
            <p className="text-body">{t("removeBody", { name: title })}</p>
            {error ? (
              <p role="alert" className="text-body text-danger">
                {t(error === "only_way_in" ? "onlyWayIn" : "unexpected")}
              </p>
            ) : null}
            <button type="submit" disabled={pending} className={buttonDanger}>
              <span className="min-w-0 truncate">{t("removeConfirm", { name: title })}</span>
            </button>
          </form>
        ) : (
          connect
        )))
      )}
    </OpenRow>
  );
}

/**
 * Identify again with the password to see and close the sessions (SA-15, ADR 0117). On getting it
 * right, the screen is rebuilt with the list. The password never comes back from the action.
 */
export function IdentifyForm({ action }: { action: Action<IdentifyState> }) {
  const t = useTranslations("account.sessions");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  return (
    <form action={formAction} className="flex max-w-md flex-col gap-4" noValidate>
      <FormError error={state.errors.form} />
      {state.blockedMinutes !== undefined ? (
        <p
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {t("blocked", { minutes: state.blockedMinutes })}
        </p>
      ) : null}
      <Field
        id="account-identify-password"
        label={t("identifyPassword")}
        error={state.errors.currentPassword}
      >
        <PasswordInput
          id="account-identify-password"
          name="currentPassword"
          required
          autoComplete="current-password"
          {...describedBy("account-identify-password", state.errors.currentPassword)}
        />
      </Field>
      <div>
        <button type="submit" disabled={pending} className={buttonPrimary}>
          {pending ? t("identifySubmitting") : t("identifySubmit")}
        </button>
      </div>
    </form>
  );
}

/**
 * The sessions form, once the session identified again: the button to close the others and that of
 * each session of the list (`children`).
 */
export function SessionsForm({
  action,
  hasOthers,
  children,
}: {
  action: Action<SessionsState>;
  hasOthers: boolean;
  children: ReactNode;
}) {
  const t = useTranslations("account.sessions");
  const [state, formAction] = useActionState(action, { errors: {} });
  return (
    <form action={formAction} className="flex flex-col gap-4">
      <FormError error={state.errors.form} />
      {children}
      {state.closed !== undefined ? (
        <p role="status" className="text-body">
          {t("closed", { count: state.closed })}
        </p>
      ) : null}
      {hasOthers ? (
        <div>
          <CloseOthersButton />
        </div>
      ) : (
        <p className="text-body text-muted-foreground">{t("onlyThis")}</p>
      )}
    </form>
  );
}

/** Close all sessions but this one. It goes inside `SessionsForm`. */
function CloseOthersButton() {
  const t = useTranslations("account.sessions");
  const { pending, data } = useFormStatus();
  return (
    <button type="submit" name="others" value="1" disabled={pending} className={buttonSecondary}>
      {pending && data?.get("others") ? t("closing") : t("closeOthers")}
    </button>
  );
}

/**
 * Close one of the other sessions. It goes inside `SessionsForm`; on closing, it leaves the list.
 */
export function CloseSessionButton({
  sessionId,
  label,
}: {
  sessionId: string;
  /** Accessible name of the button: it says which session it closes. */
  label: string;
}) {
  const t = useTranslations("account.sessions");
  const { pending, data } = useFormStatus();
  return (
    <button
      type="submit"
      name="only"
      value={sessionId}
      disabled={pending}
      aria-label={label}
      className={`${buttonSecondary} shrink-0`}
    >
      {pending && data?.get("only") === sessionId ? t("closing") : t("close")}
    </button>
  );
}

/** The language of the screen, in this browser. It is changed at once. */
export function LanguagePicker() {
  const t = useTranslations("locale");
  const locale = useLocale();
  const router = useRouter();
  const [shown, show] = useOptimistic(locale);
  const [, startTransition] = useTransition();
  return (
    <Segmented<Locale>
      label={t("label")}
      value={shown}
      options={LOCALES.map((value) => ({ value, label: t(value), lang: value }))}
      onChange={(next) => {
        if (next === shown) return;
        startTransition(async () => {
          show(next);
          await setLocaleAction(next);
          router.refresh();
        });
      }}
    />
  );
}

const MODE_ICONS = { light: Sun, dark: Moon, system: Monitor } as const;

/** Light, dark or as the computer or the phone is set, in this browser. */
export function ModePicker({ mode }: { mode: Mode }) {
  const t = useTranslations("mode");
  const router = useRouter();
  const [shown, show] = useOptimistic(mode);
  const [, startTransition] = useTransition();
  return (
    <Segmented<Mode>
      label={t("label")}
      value={shown}
      options={MODES.map((value) => {
        const Icon = MODE_ICONS[value];
        return { value, label: t(value), icon: <Icon aria-hidden className="size-3.5" /> };
      })}
      onChange={(next) => {
        if (next === shown) return;
        // It is applied at once; the cookie makes the server's next paint come out the same.
        document.documentElement.dataset.mode = next;
        startTransition(async () => {
          show(next);
          await setModeAction(next);
          router.refresh();
        });
      }}
    />
  );
}
