"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { WorkspaceFields } from "@/components/forms/workspace-fields";
import { buttonPrimary } from "@/components/state-panel";
import type { SetupState } from "./types";

export function SetupForm({
  action,
  passwordMin,
}: {
  action: (state: SetupState, form: FormData) => Promise<SetupState>;
  passwordMin: number;
}) {
  const t = useTranslations("setup");
  const [state, formAction, pending] = useActionState(action, { errors: {}, values: null });
  const errors = state.errors;
  const values = state.values;
  const passwordHint = t("passwordHint", { min: passwordMin });

  return (
    <form action={formAction} className="flex flex-col gap-6" noValidate>
      <header className="flex flex-col gap-1">
        <h1 className="text-heading font-strong">{t("title")}</h1>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </header>

      <FormError error={errors.form} />

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 text-body font-strong">{t("ownerSection")}</legend>
        <Field id="owner-name" label={t("ownerName")} error={errors.ownerName}>
          <input
            id="owner-name"
            name="ownerName"
            required
            maxLength={120}
            autoComplete="name"
            defaultValue={values?.ownerName ?? ""}
            className={inputClass}
            {...describedBy("owner-name", errors.ownerName)}
          />
        </Field>
        <Field id="owner-email" label={t("email")} error={errors.email}>
          <input
            id="owner-email"
            name="email"
            type="email"
            required
            autoComplete="email"
            defaultValue={values?.email ?? ""}
            className={inputClass}
            {...describedBy("owner-email", errors.email)}
          />
        </Field>
        <Field
          id="owner-password"
          label={t("password")}
          hint={passwordHint}
          error={errors.password}
        >
          <input
            id="owner-password"
            name="password"
            type="password"
            required
            minLength={passwordMin}
            autoComplete="new-password"
            className={inputClass}
            {...describedBy("owner-password", errors.password, passwordHint)}
          />
        </Field>
        <Field id="owner-password2" label={t("passwordConfirm")} error={errors.passwordConfirm}>
          <input
            id="owner-password2"
            name="passwordConfirm"
            type="password"
            required
            autoComplete="new-password"
            className={inputClass}
            {...describedBy("owner-password2", errors.passwordConfirm)}
          />
        </Field>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 text-body font-strong">{t("workspaceSection")}</legend>
        <WorkspaceFields
          errors={errors}
          suggestFormatLocale={values?.formatLocale === undefined}
          initial={{
            name: values?.name ?? "",
            slug: values?.slug ?? "",
            timezone: values?.timezone ?? "",
            locale: values?.locale ?? "",
            formatLocale: values?.formatLocale ?? "",
            currency: values?.currency ?? "",
            weekStart: values?.weekStart ? Number(values.weekStart) : null,
          }}
        />
      </fieldset>

      <button type="submit" disabled={pending} className={buttonPrimary}>
        {pending ? t("submitting") : t("submit")}
      </button>
    </form>
  );
}
