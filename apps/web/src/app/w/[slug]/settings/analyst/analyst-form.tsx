"use client";

import type { EngineCatalog } from "@mixto/agent";
import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { KeptSelect } from "@/components/forms/kept-select";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import type { FormState } from "../actions";

/** Provider, model, key and daily limit of the analyst (ADR 0300). The key field starts empty. */
export function AnalystForm({
  action,
  remove,
  providers,
  initial,
  defaultPerDay,
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  remove: () => Promise<void>;
  providers: readonly EngineCatalog[];
  initial: { provider: string; model: string; questionsPerDay: number | null } | null;
  defaultPerDay: string;
}) {
  const t = useTranslations("settings.analyst");
  const tf = useTranslations("forms");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const [provider, setProvider] = useState(initial?.provider ?? providers[0]?.id ?? "");
  const [model, setModel] = useState(initial?.model ?? "");
  const models = providers.find((one) => one.id === provider)?.models ?? [];
  // None is chosen for the person: the first of a list can be the most expensive one, or one that
  // does not serve for this, and they are the ones who pay for it.
  const chosen = models.some((one) => one.id === model) ? model : "";
  const keyHint = initial?.provider === provider ? t("apiKeyKept") : t("apiKeyHint");
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <form action={formAction} className="flex flex-col gap-6" noValidate>
        <FormError error={state.errors.form} />
        <Field id="analyst-provider" label={t("provider")} error={state.errors.provider}>
          <KeptSelect
            id="analyst-provider"
            name="provider"
            value={provider}
            onChange={(event) => setProvider(event.target.value)}
            className={inputClass}
          >
            {providers.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </KeptSelect>
        </Field>
        <Field id="analyst-model" label={t("model")} error={state.errors.model}>
          <KeptSelect
            id="analyst-model"
            name="model"
            value={chosen}
            onChange={(event) => setModel(event.target.value)}
            className={inputClass}
            {...describedBy("analyst-model", state.errors.model)}
          >
            {chosen === "" ? <option value="">{t("choose")}</option> : null}
            {models.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </KeptSelect>
        </Field>
        <Field id="analyst-key" label={t("apiKey")} hint={keyHint} error={state.errors.apiKey}>
          <input
            id="analyst-key"
            name="apiKey"
            type="password"
            autoComplete="off"
            className={inputClass}
            {...describedBy("analyst-key", state.errors.apiKey, keyHint)}
          />
        </Field>
        <Field
          id="analyst-per-day"
          label={t("questionsPerDay")}
          hint={t("questionsPerDayHint", { count: defaultPerDay })}
          error={state.errors.questionsPerDay}
        >
          <input
            id="analyst-per-day"
            name="questionsPerDay"
            type="text"
            inputMode="numeric"
            defaultValue={initial?.questionsPerDay ?? ""}
            className={inputClass}
            {...describedBy("analyst-per-day", state.errors.questionsPerDay, "hint")}
          />
        </Field>
        <p className="text-caption text-muted-foreground">{t("sends")}</p>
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
      {initial ? (
        <form action={remove}>
          <button type="submit" className={buttonSecondary}>
            {t("remove")}
          </button>
        </form>
      ) : null}
    </div>
  );
}
