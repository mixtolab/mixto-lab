"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import { type SignInFormState, signInAction } from "@/server/auth/actions";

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
        <label htmlFor="login-password" className="text-body font-emphasis">
          {t("password")}
        </label>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          aria-invalid={failed}
          aria-describedby={failed ? "login-error" : undefined}
          required
          className={inputClass}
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
