"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import {
  type ConfirmLinkFormState,
  cancelOidcLinkAction,
  confirmOidcLinkAction,
} from "@/server/auth/actions";

const INITIAL: ConfirmLinkFormState = { status: "idle" };

export function LinkForm({ email }: { email: string }) {
  const t = useTranslations("auth.link");
  const [state, action, pending] = useActionState(confirmOidcLinkAction, INITIAL);
  const failed = state.status !== "idle";

  return (
    <div className="flex flex-col gap-3">
      <form action={action} className="flex flex-col gap-4">
        {/* Para que el gestor de contraseñas del navegador sepa de qué cuenta se trata. */}
        <input type="hidden" name="email" autoComplete="username" value={email} readOnly />
        <div className="flex flex-col gap-1.5">
          <label htmlFor="link-password" className="text-body font-emphasis">
            {t("password")}
          </label>
          <input
            id="link-password"
            name="password"
            type="password"
            autoComplete="current-password"
            aria-invalid={failed}
            aria-describedby={failed ? "link-error" : undefined}
            required
            className={inputClass}
          />
        </div>
        {failed ? (
          <p
            id="link-error"
            role="alert"
            className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
          >
            {state.status === "blocked"
              ? t("blocked", { minutes: state.minutes })
              : state.status === "busy"
                ? t("busy")
                : t("invalid")}
          </p>
        ) : null}
        <button type="submit" disabled={pending} className={buttonPrimary}>
          {pending ? t("submitting") : t("submit")}
        </button>
      </form>
      <form action={cancelOidcLinkAction}>
        <button type="submit" className={`${buttonSecondary} w-full`}>
          {t("cancel")}
        </button>
      </form>
    </div>
  );
}
