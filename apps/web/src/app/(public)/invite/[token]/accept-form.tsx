"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { PasswordInput } from "@/components/forms/password-input";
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
  /** The email the new account will have, which is that of the invitation. Null: there is one. */
  newAccount: { email: string } | null;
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
          <Field id="invite-email" label={t("email")}>
            {/* It is not changed: it is there to be seen, and for who keeps the password. */}
            <input
              id="invite-email"
              type="email"
              readOnly
              autoComplete="username"
              value={newAccount.email}
              className="w-full min-w-0 bg-transparent text-body text-muted-foreground"
            />
          </Field>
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
            <PasswordInput
              id="invite-password"
              name="password"
              required
              minLength={passwordMin}
              autoComplete="new-password"
              {...describedBy("invite-password", errors.password, hint)}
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
