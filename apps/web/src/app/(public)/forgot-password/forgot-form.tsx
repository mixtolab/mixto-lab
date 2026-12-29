"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { requestPasswordResetAction } from "./actions";
import type { ForgotState } from "./types";

const INITIAL: ForgotState = { status: "idle" };

/**
 * Ask for the link by mail. On submitting it, the screen says the same whether or not the account
 * exists.
 */
export function ForgotForm({ loginHref, minutes }: { loginHref: string; minutes: number }) {
  const t = useTranslations("auth.forgot");
  const [state, action, pending] = useActionState(requestPasswordResetAction, INITIAL);

  if (state.status === "sent" || state.status === "unavailable") {
    const sent = state.status === "sent";
    return (
      <div role="status" className="flex flex-col gap-4">
        <h2 className="text-subtitle font-strong">{sent ? t("sentTitle") : t("noMailTitle")}</h2>
        <p className="text-body">{sent ? t("sentBody", { minutes }) : t("noMailBody")}</p>
        <Link href={loginHref} className={buttonSecondary}>
          {t("back")}
        </Link>
      </div>
    );
  }

  const failed = state.status === "invalid" || state.status === "blocked";
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <p className="text-body">{t("intro")}</p>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="forgot-email" className="text-body font-emphasis">
          {t("email")}
        </label>
        <input
          id="forgot-email"
          name="email"
          type="email"
          autoComplete="username"
          aria-invalid={state.status === "invalid" ? true : undefined}
          aria-describedby={failed ? "forgot-error" : undefined}
          required
          className={inputClass}
        />
      </div>
      {failed ? (
        <p
          id="forgot-error"
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {state.status === "blocked" ? t("blocked", { minutes: state.minutes }) : t("invalid")}
        </p>
      ) : null}
      <button type="submit" disabled={pending} className={buttonPrimary}>
        {pending ? t("submitting") : t("submit")}
      </button>
      <Link href={loginHref} className="text-center text-body text-primary underline">
        {t("back")}
      </Link>
    </form>
  );
}
