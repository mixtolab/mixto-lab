"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { inputClass } from "@/components/forms/field";
import { PasswordInput } from "@/components/forms/password-input";
import { buttonPrimary } from "@/components/state-panel";
import { type SignInFormState, signInAction } from "@/server/auth/actions";
import { FORGOT_PASSWORD_PATH } from "@/server/auth/paths";

const INITIAL: SignInFormState = { status: "idle" };

export function LoginForm({ next }: { next: string }) {
  const t = useTranslations("auth.signIn");
  const [state, action, pending] = useActionState(signInAction, INITIAL);
  const failed = state.status !== "idle";

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="login-email" className="text-body font-emphasis">
          {t("email")}
        </label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="username"
          defaultValue={failed ? state.email : ""}
          aria-invalid={failed}
          aria-describedby={failed ? "login-error" : undefined}
          required
          className={inputClass}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor="login-password" className="text-body font-emphasis">
            {t("password")}
          </label>
          <Link
            href={FORGOT_PASSWORD_PATH}
            className="text-support text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {t("forgot")}
          </Link>
        </div>
        <PasswordInput
          id="login-password"
          name="password"
          autoComplete="current-password"
          aria-invalid={failed}
          aria-describedby={failed ? "login-error" : undefined}
          required
        />
      </div>
      {failed ? (
        <p
          id="login-error"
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
  );
}
