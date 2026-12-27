"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { FormError } from "@/components/forms/field";
import { WorkspaceFields, type WorkspaceFieldValues } from "@/components/forms/workspace-fields";
import { buttonPrimary } from "@/components/state-panel";
import type { FormState } from "../actions";

export function GeneralForm({
  action,
  initial,
}: {
  action: (state: FormState, form: FormData) => Promise<FormState>;
  initial: WorkspaceFieldValues;
}) {
  const t = useTranslations("forms");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  return (
    <form action={formAction} className="flex max-w-2xl flex-col gap-6" noValidate>
      <FormError error={state.errors.form} />
      <WorkspaceFields initial={initial} errors={state.errors} />
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={buttonPrimary}>
          {pending ? t("saving") : t("save")}
        </button>
        {state.saved && !pending ? (
          <p role="status" className="text-body text-success">
            {t("saved")}
          </p>
        ) : null}
      </div>
    </form>
  );
}
