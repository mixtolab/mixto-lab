"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import type { AcceptState } from "./types";

/**
 * Accept: with a new account it asks for name and password; with the account already open, only to
 * confirm.
 */
export function AcceptForm({
  action,
  newAccount,
  passwordMin,
}: {
  action: (state: AcceptState, form: FormData) => Promise<AcceptState>;
  newAccount: boolean;
  passwordMin: number;
}) {
  const t = useTranslations("invite");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const errors = state.errors;
  const hint = t("passwordHint", { min: passwordMin });
  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <FormError error={errors.form} />
      {newAccount ? (
        <>
          <p className="text-body">{t("createAccount")}</p>
          <Field id="invite-name" label={t("name")} error={errors.name}>
            <input
              id="invite-name"
              name="name"
              required
              maxLength={120}
              autoComplete="name"
              defaultValue={state.name ?? ""}
              className={inputClass}
              {...describedBy("invite-name", errors.name)}
            />
          </Field>
          <Field id="invite-password" label={t("password")} hint={hint} error={errors.password}>
            <input
              id="invite-password"
              name="password"
              type="password"
              required
              minLength={passwordMin}
              autoComplete="new-password"
              className={inputClass}
              {...describedBy("invite-password", errors.password, hint)}
            />
          </Field>
          <Field id="invite-password2" label={t("passwordConfirm")} error={errors.passwordConfirm}>
            <input
              id="invite-password2"
              name="passwordConfirm"
              type="password"
              required
              autoComplete="new-password"
              className={inputClass}
              {...describedBy("invite-password2", errors.passwordConfirm)}
            />
          </Field>
        </>
      ) : null}
      <button type="submit" disabled={pending} className={buttonPrimary}>
        {pending ? t("accepting") : t("accept")}
      </button>
    </form>
  );
}
