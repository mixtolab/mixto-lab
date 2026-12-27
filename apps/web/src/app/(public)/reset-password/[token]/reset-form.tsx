"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import type { ResetState } from "./types";

/** Elegir la contraseña nueva, dos veces para no equivocarse al escribirla. */
export function ResetForm({
  action,
  passwordMin,
}: {
  action: (state: ResetState, form: FormData) => Promise<ResetState>;
  passwordMin: number;
}) {
  const t = useTranslations("auth.reset");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const errors = state.errors;
  const hint = t("passwordHint", { min: passwordMin });
  return (
    <form action={formAction} className="flex flex-col gap-4" noValidate>
      <FormError error={errors.form} />
      <Field id="reset-password" label={t("password")} hint={hint} error={errors.password}>
        <input
          id="reset-password"
          name="password"
          type="password"
          required
          minLength={passwordMin}
          autoComplete="new-password"
          className={inputClass}
          {...describedBy("reset-password", errors.password, hint)}
        />
      </Field>
      <Field id="reset-password2" label={t("passwordConfirm")} error={errors.passwordConfirm}>
        <input
          id="reset-password2"
          name="passwordConfirm"
          type="password"
          required
          autoComplete="new-password"
          className={inputClass}
          {...describedBy("reset-password2", errors.passwordConfirm)}
        />
      </Field>
      <button type="submit" disabled={pending} className={buttonPrimary}>
        {pending ? t("submitting") : t("submit")}
      </button>
    </form>
  );
}
