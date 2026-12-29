"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useActionState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { setLocaleAction } from "@/app/actions/preferences";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { LOCALES } from "@/i18n/locales";
import type { IdentifyState, PasswordState, SessionsState } from "./types";

type Action<S> = (state: S, form: FormData) => Promise<S>;

/**
 * Change the password: first the current one, then the new one twice so as not to make a mistake
 * typing it. Passwords never come back from the action: the form is left empty.
 */
export function PasswordForm({
  action,
  passwordMin,
}: {
  action: Action<PasswordState>;
  passwordMin: number;
}) {
  const t = useTranslations("account.password");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const errors = state.errors;
  const hint = t("newHint", { min: passwordMin });
  return (
    <form action={formAction} className="flex max-w-md flex-col gap-4" noValidate>
      <FormError error={errors.form} />
      {state.blockedMinutes !== undefined ? (
        <p
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {t("blocked", { minutes: state.blockedMinutes })}
        </p>
      ) : null}
      {state.sessionsClosed !== undefined ? (
        <p role="status" className="rounded-theme border bg-muted px-3 py-2 text-body">
          {t("done", { count: state.sessionsClosed })}
        </p>
      ) : null}
      <Field id="account-current" label={t("current")} error={errors.currentPassword}>
        <input
          id="account-current"
          name="currentPassword"
          type="password"
          required
          autoComplete="current-password"
          className={inputClass}
          {...describedBy("account-current", errors.currentPassword)}
        />
      </Field>
      <Field id="account-new" label={t("new")} hint={hint} error={errors.password}>
        <input
          id="account-new"
          name="password"
          type="password"
          required
          minLength={passwordMin}
          autoComplete="new-password"
          className={inputClass}
          {...describedBy("account-new", errors.password, hint)}
        />
      </Field>
      <Field id="account-new2" label={t("confirm")} error={errors.passwordConfirm}>
        <input
          id="account-new2"
          name="passwordConfirm"
          type="password"
          required
          autoComplete="new-password"
          className={inputClass}
          {...describedBy("account-new2", errors.passwordConfirm)}
        />
      </Field>
      <div>
        <button type="submit" disabled={pending} className={buttonPrimary}>
          {pending ? t("submitting") : t("submit")}
        </button>
      </div>
    </form>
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
        <input
          id="account-identify-password"
          name="currentPassword"
          type="password"
          required
          autoComplete="current-password"
          className={inputClass}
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
      {hasOthers ? (
        <div>
          <CloseOthersButton />
        </div>
      ) : (
        <p className="text-body text-muted-foreground">{t("onlyThis")}</p>
      )}
      {state.closed !== undefined ? (
        <p role="status" className="text-body">
          {t("closed", { count: state.closed })}
        </p>
      ) : null}
      {children}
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

/**
 * The interface language in this browser. It is the same preference as that of the account menu
 * (the language cookie, `setLocaleAction`): here it is shown, not saved anywhere else.
 */
export function LocalePicker() {
  const t = useTranslations("locale");
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex max-w-xs flex-col gap-1.5">
      <label htmlFor="account-locale" className="text-body font-emphasis">
        {t("label")}
      </label>
      <select
        id="account-locale"
        value={locale}
        disabled={pending}
        onChange={(event) => {
          const next = event.currentTarget.value;
          startTransition(async () => {
            await setLocaleAction(next);
            router.refresh();
          });
        }}
        className={inputClass}
      >
        {LOCALES.map((l) => (
          <option key={l} value={l} lang={l}>
            {t(l)}
          </option>
        ))}
      </select>
    </div>
  );
}
