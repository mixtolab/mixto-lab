"use client";

import { buttonClass } from "@mixto/ui";
import { useTranslations } from "next-intl";
import { useActionState, useState } from "react";
import { FormError } from "@/components/forms/field";
import { buttonDanger, buttonSecondary } from "@/components/state-panel";
import type { FormState } from "../actions";

/** Revoke a key. It asks for a second confirmation: the agent is left out at once. */
export function RevokeKey({
  grantId,
  name,
  action,
}: {
  grantId: string;
  name: string;
  action: (state: FormState, form: FormData) => Promise<FormState>;
}) {
  const t = useTranslations("settings.agents.keys");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const [confirming, setConfirming] = useState(false);
  return (
    <form
      action={formAction}
      className={`flex flex-col items-start gap-2 ${confirming ? "w-full" : ""}`}
    >
      <input type="hidden" name="grantId" value={grantId} />
      {confirming ? (
        <>
          <p className="text-support">{t("revokeWarning")}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={pending}
              aria-label={t("revokeConfirmLabel", { name })}
              className={buttonDanger}
            >
              {pending ? t("revoking") : t("revokeConfirm")}
            </button>
            <button type="button" onClick={() => setConfirming(false)} className={buttonSecondary}>
              {t("cancel")}
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          aria-label={t("revokeLabel", { name })}
          className={`${buttonClass("secondary", "small")} max-md:h-touch`}
        >
          {t("revoke")}
        </button>
      )}
      <FormError error={state.errors.form} />
    </form>
  );
}
