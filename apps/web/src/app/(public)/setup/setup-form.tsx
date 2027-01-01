"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useActionState, useEffect, useRef, useState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { PasswordInput } from "@/components/forms/password-input";
import { useTypedBefore } from "@/components/forms/typed-before";
import { WorkspaceFields } from "@/components/forms/workspace-fields";
import {
  ArrivedAs,
  ProviderButtons,
  type ProviderChoice,
} from "@/components/sign-in/provider-buttons";
import { buttonPrimary } from "@/components/state-panel";
import type { LoginError } from "@/server/auth/oidc-http";
import { SETUP_PATH } from "@/server/auth/paths";
import type { ProviderKind } from "@/server/auth/provider-kinds";
import type { SetupState, SetupStep } from "./types";

/**
 * First run in two steps, in a single form (ADR 0383): the account is checked on passing to the
 * space, and nothing is created until the end. What was typed in the first step stays in the page
 * while the second one is filled in; the password is never sent back by the server.
 */
export function SetupForm({
  action,
  passwordMin,
  place,
  providers,
  arrived,
  failed,
}: {
  action: (state: SetupState, form: FormData) => Promise<SetupState>;
  passwordMin: number;
  /** Where the account and the data stay: it is what whoever opens this asks first. */
  place: "mac" | "computer" | "server";
  providers: readonly ProviderChoice[];
  /** With which account of a provider they came back. */
  arrived: { kind: ProviderKind; name: string | null; email: string } | null;
  /** Why the provider did not confirm who they are. */
  failed: LoginError | null;
}) {
  const t = useTranslations("setup");
  const signIn = useTranslations("auth.signIn");
  const [state, formAction, pending] = useActionState(action, {
    step: arrived ? "space" : "account",
    errors: {},
    values: null,
  });
  const [step, setStep] = useState<SetupStep>(state.step);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const nameField = useTypedBefore(setName);
  const emailField = useTypedBefore(setEmail);
  const passwordField = useTypedBefore(setPassword);
  const space = useRef<HTMLDivElement>(null);
  const account = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  useEffect(() => setStep(state.step), [state]);
  // The step that opens takes the focus, which was on a button that is no longer there.
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    const opened = step === "space" ? space.current : account.current;
    opened?.querySelector<HTMLElement>("input:not([type=hidden])")?.focus();
  }, [step]);

  const { errors, values } = state;
  const passwordHint = t("passwordHint", { min: passwordMin });
  const onAccount = step === "account";
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h1 className="text-heading font-strong">{onAccount ? t("title") : t("spaceTitle")}</h1>
        <p className="text-body text-muted-foreground">
          {onAccount ? t("intro", { place }) : t("spaceIntro")}
        </p>
      </header>

      {failed && onAccount ? (
        <p
          role="alert"
          className="rounded-theme border border-danger px-3 py-2 text-body text-danger"
        >
          {signIn(`errors.${failed}`)}
        </p>
      ) : null}

      {onAccount ? (
        <ProviderButtons providers={providers} fields={{ purpose: "setup" }} or={signIn("or")} />
      ) : arrived ? (
        <ArrivedAs
          kind={arrived.kind}
          title={t("arrivedAs", { name: arrived.name ?? arrived.email })}
          detail={arrived.name ? arrived.email : undefined}
        >
          <Link
            href={`${SETUP_PATH}?other=1`}
            className="shrink-0 text-support text-primary underline underline-offset-2"
          >
            {t("other")}
          </Link>
        </ArrivedAs>
      ) : null}

      <form action={formAction} className="flex flex-col gap-4" noValidate>
        <input type="hidden" name="step" value={step} />
        {arrived ? <input type="hidden" name="with" value="provider" /> : null}
        <FormError error={errors.form} />

        <div ref={account} hidden={!onAccount} className={onAccount ? "flex flex-col gap-4" : ""}>
          <Field id="owner-name" label={t("ownerName")} error={errors.ownerName}>
            <input
              ref={nameField}
              id="owner-name"
              name="ownerName"
              required
              maxLength={120}
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={inputClass}
              {...describedBy("owner-name", errors.ownerName)}
            />
          </Field>
          <Field id="owner-email" label={t("email")} error={errors.email}>
            <input
              ref={emailField}
              id="owner-email"
              name="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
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
            <PasswordInput
              ref={passwordField}
              id="owner-password"
              name="password"
              required
              minLength={passwordMin}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              {...describedBy("owner-password", errors.password, passwordHint)}
            />
          </Field>
        </div>

        {/* It is there from the start: whoever goes back to the account loses nothing of it. */}
        <div ref={space} hidden={onAccount}>
          <WorkspaceFields
            brief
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
        </div>

        <button type="submit" disabled={pending} className={buttonPrimary}>
          {pending ? t("submitting") : onAccount ? t("next") : t("submit")}
        </button>
        {onAccount || arrived ? null : (
          <button
            type="button"
            onClick={() => setStep("account")}
            className="self-start text-support text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {t("back")}
          </button>
        )}
      </form>
    </div>
  );
}
