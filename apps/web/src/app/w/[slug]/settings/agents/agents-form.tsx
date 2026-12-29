"use client";

import { Switch } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Field, FormError, inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import type { FormState } from "../actions";

/** El interruptor general de los agentes y su tope de llamadas por 24 horas. */
export function AgentsForm({
  action,
  initial,
  defaultCap,
  defaultRetention,
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  initial: { enabled: boolean; callsPerDay: number | null; retentionDays: number | null };
  defaultCap: string;
  defaultRetention: string;
}) {
  const t = useTranslations("settings.agents");
  const tf = useTranslations("forms");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  return (
    <form action={formAction} className="flex max-w-2xl flex-col gap-6" noValidate>
      <FormError error={state.errors.form} />
      <div className="flex flex-col gap-1.5">
        <Switch name="enabled" defaultChecked={initial.enabled} label={t("enabled")} />
        <p className="text-caption text-muted-foreground">{t("enabledHint")}</p>
      </div>
      <Field
        id="agents-calls-per-day"
        label={t("callsPerDay")}
        hint={t("callsPerDayHint", { count: defaultCap })}
        error={state.errors.callsPerDay}
      >
        <input
          id="agents-calls-per-day"
          name="callsPerDay"
          type="text"
          inputMode="numeric"
          defaultValue={initial.callsPerDay ?? ""}
          className={inputClass}
          aria-describedby="agents-calls-per-day-hint"
        />
      </Field>
      <Field
        id="agents-retention-days"
        label={t("retentionDays")}
        hint={t("retentionDaysHint", { count: defaultRetention })}
        error={state.errors.retentionDays}
      >
        <input
          id="agents-retention-days"
          name="retentionDays"
          type="text"
          inputMode="numeric"
          defaultValue={initial.retentionDays ?? ""}
          className={inputClass}
          aria-describedby="agents-retention-days-hint"
        />
      </Field>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={buttonPrimary}>
          {pending ? tf("saving") : tf("save")}
        </button>
        {state.saved && !pending ? (
          <p role="status" className="text-body text-success">
            {tf("saved")}
          </p>
        ) : null}
      </div>
    </form>
  );
}
