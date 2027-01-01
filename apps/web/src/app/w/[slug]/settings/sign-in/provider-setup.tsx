"use client";

import { buttonClass } from "@mixto/ui";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useActionState, useEffect, useRef, useState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { PasswordInput } from "@/components/forms/password-input";
import { OpenRow } from "@/components/settings/open-row";
import { SettingsLine, SettingsRow } from "@/components/settings/section";
import { ProviderMark } from "@/components/sign-in/provider-mark";
import { buttonDanger, buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { copyAddress } from "@/lib/viewer/share";
import type { ProviderView } from "@/server/sign-in-settings";
import type { SignInProviderState } from "../actions";

type Action = (state: SignInProviderState, form: FormData) => Promise<SignInProviderState>;

/** Where the keys are made. */
const CONSOLES = {
  google: "https://console.cloud.google.com/auth/clients",
  apple: "https://developer.apple.com/account/resources/identifiers/list/serviceId",
} as const;

/** What is on. The word says it; the dot is only for finding it. */
export function OnMark({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-baseline gap-2">
      <span aria-hidden className="size-1.5 shrink-0 -translate-y-px rounded-pill bg-success" />
      <span>{children}</span>
    </span>
  );
}

function Step({ number, children }: { number: number; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2.5">
      <span
        aria-hidden
        className="flex size-6 items-center justify-center rounded-pill bg-accent text-caption font-strong text-accent-foreground"
      >
        {number}
      </span>
      <div className="flex min-w-0 flex-col items-start gap-2 pt-0.5">{children}</div>
    </li>
  );
}

/** An address to take to the provider. Without a clipboard it can be selected (ADR 0298). */
function CopyAddress({ value }: { value: string }) {
  const t = useTranslations("settings.signIn");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex w-full items-center gap-2 rounded-theme border bg-muted py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 text-support wrap-anywhere select-all">{value}</code>
      <button
        type="button"
        className={`${buttonSecondary} shrink-0`}
        onClick={async () =>
          setCopied((await copyAddress(navigator.clipboard, value)) === "copied")
        }
      >
        {copied ? (
          <Check aria-hidden className="size-4" />
        ) : (
          <Copy aria-hidden className="size-4" />
        )}
        {copied ? t("copied") : t("copy")}
      </button>
    </div>
  );
}

/** Apple names the file after the key: `AuthKey_ABC123DEFG.p8`. */
const KEY_FILE = /^AuthKey_([A-Z0-9]{6,20})\.p8$/;

/**
 * Apple's key is a file. It is read here, and what it says goes with the form. The button is the
 * label of the field: that of the browser speaks the language of the browser, not that of the app.
 */
function KeyFile({
  error,
  hint,
  onKeyId,
}: {
  error: string | undefined;
  hint: string;
  onKeyId: (id: string) => void;
}) {
  const t = useTranslations("settings.signIn");
  const [chosen, setChosen] = useState<{ name: string; text: string } | null>(null);
  return (
    <Field id="sign-in-key" label={t("apple.key")} hint={hint} error={error}>
      <span className="flex min-w-0 items-center gap-2.5">
        <input
          id="sign-in-key"
          type="file"
          accept=".p8"
          className="peer sr-only"
          {...describedBy("sign-in-key", error, hint)}
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            const id = KEY_FILE.exec(file.name)?.[1];
            if (id) onKeyId(id);
            setChosen({ name: file.name, text: await file.text() });
          }}
        />
        <label
          htmlFor="sign-in-key"
          className={`${buttonSecondary} shrink-0 cursor-pointer peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring`}
        >
          {t("apple.choose")}
        </label>
        <span className="min-w-0 text-support wrap-anywhere text-muted-foreground">
          {chosen?.name}
        </span>
      </span>
      <input type="hidden" name="secret" value={chosen?.text ?? ""} />
    </Field>
  );
}

/** What is being asked would leave people out: how many. */
function LeavesOut({ count, name }: { count: number | undefined; name: string }) {
  const t = useTranslations("settings.signIn");
  if (count === undefined) return null;
  return (
    <p role="alert" className="rounded-theme border border-warning px-3 py-2 text-body">
      {t("leavesOut", { count, name })}
    </p>
  );
}

/** Once it was said how many, asking for it again is saying yes. */
const Confirmed = ({ of }: { of: SignInProviderState }) =>
  of.leavesOut === undefined ? null : <input type="hidden" name="confirmed" value="1" />;

/** One provider of the installation: how it is today and, in its own row, how it is set up. */
export function ProviderSetupRow({
  provider,
  desktop,
  save,
  turn,
  remove,
}: {
  provider: ProviderView;
  /** In the desktop app the person signs in in their browser, and there is no address to register. */
  desktop: boolean;
  save: Action;
  turn: Action;
  remove: Action;
}) {
  const t = useTranslations("settings.signIn");
  const { kind, source, on, impediment, people } = provider;
  const [open, setOpen] = useState(false);
  const title = kind === "other" ? (provider.name ?? t("other.title")) : t(`${kind}.title`);
  const mark = <ProviderMark kind={kind} />;
  const active = people > 0 ? t("activeWith", { count: people }) : t("active");

  if (source === "server") {
    return (
      <SettingsRow icon={mark} name={title}>
        <OnMark>{t("byServer", { state: active })}</OnMark>
      </SettingsRow>
    );
  }
  if (impediment !== null && source === null) {
    return (
      <SettingsRow icon={mark} name={title}>
        {t(impediment === "desktop" ? "apple.desktop" : "needsAddress")}
      </SettingsRow>
    );
  }
  if (source === "installation") {
    return <InstalledRow mark={mark} name={title} on={on} desktop={desktop} turn={turn} />;
  }
  const value = on ? (
    <OnMark>{active}</OnMark>
  ) : source !== null ? (
    t("off")
  ) : kind === "other" ? (
    t("other.what")
  ) : (
    t("notSet")
  );
  return (
    <OpenRow
      icon={mark}
      name={title}
      value={value}
      label={t(source !== null ? "edit" : kind === "other" ? "add" : "setUp")}
      open={open}
      onOpenChange={setOpen}
    >
      <div className="flex flex-col gap-5">
        <SetupForm
          provider={provider}
          desktop={desktop}
          save={save}
          onDone={() => setOpen(false)}
        />
        {source === null ? null : <TurnForms name={title} on={on} turn={turn} remove={remove} />}
      </div>
    </OpenRow>
  );
}

/** The client the installation came with has nothing to set up: it is turned off and on. */
function InstalledRow({
  mark,
  name,
  on,
  desktop,
  turn,
}: {
  mark: ReactNode;
  name: string;
  on: boolean;
  desktop: boolean;
  turn: Action;
}) {
  const t = useTranslations("settings.signIn");
  const [state, action, pending] = useActionState(turn, { errors: {} });
  const told = state.errors.form !== undefined || state.leavesOut !== undefined;
  return (
    <li>
      <SettingsLine
        icon={mark}
        name={name}
        action={
          <form action={action} className="shrink-0">
            <input type="hidden" name="on" value={on ? "0" : "1"} />
            <Confirmed of={state} />
            <button
              type="submit"
              disabled={pending}
              className={`${buttonClass("secondary", "small")} max-md:h-touch`}
            >
              {state.leavesOut !== undefined ? t("turnOffAnyway") : t(on ? "turnOff" : "turnOn")}
              <span className="sr-only">{` ${name}`}</span>
            </button>
          </form>
        }
      >
        {on ? <OnMark>{t(desktop ? "withApp" : "withInstallation")}</OnMark> : t("off")}
      </SettingsLine>
      {told ? (
        <div className="px-3 pb-4 @lg:pl-13">
          <FormError error={state.errors.form} />
          <LeavesOut count={state.leavesOut} name={name} />
        </div>
      ) : null}
    </li>
  );
}

function SetupForm({
  provider,
  desktop,
  save,
  onDone,
}: {
  provider: ProviderView;
  desktop: boolean;
  save: Action;
  onDone: () => void;
}) {
  const t = useTranslations("settings.signIn");
  const { kind, source } = provider;
  const [state, action, pending] = useActionState(save, { errors: {} });
  const [keyId, setKeyId] = useState(provider.keyId ?? "");
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (state.saved) done.current();
  }, [state]);
  const { errors, typed } = state;
  const was = (field: "clientId" | "teamId" | "issuer" | "name") =>
    typed?.[field] ?? provider[field] ?? "";
  const secretHint = t(source === "app" ? "secretKept" : "secretOnce");
  const field = (
    name: "clientId" | "teamId" | "issuer" | "name",
    label: string,
    extra: { type?: string; placeholder?: string } = {},
  ) => (
    <Field id={`sign-in-${name}`} label={label} error={errors[name]}>
      <input
        id={`sign-in-${name}`}
        name={name}
        defaultValue={was(name)}
        required
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className={inputClass}
        {...extra}
        {...describedBy(`sign-in-${name}`, errors[name])}
      />
    </Field>
  );
  const secret = (
    <Field id="sign-in-secret" label={t("secret")} hint={secretHint} error={errors.secret}>
      <PasswordInput
        id="sign-in-secret"
        name="secret"
        autoComplete="off"
        {...describedBy("sign-in-secret", errors.secret, secretHint)}
      />
    </Field>
  );
  return (
    <form action={action} noValidate>
      <ol className="flex flex-col gap-5">
        <Step number={1}>
          <p className="text-body">{t(`${kind}.make`, { desktop: desktop ? "yes" : "no" })}</p>
          {kind === "other" ? null : (
            <a href={CONSOLES[kind]} target="_blank" rel="noreferrer" className={buttonSecondary}>
              <ExternalLink aria-hidden className="size-4" />
              {t(`${kind}.open`)}
            </a>
          )}
        </Step>
        {/* A client for desktop apps takes any address of this computer. */}
        {desktop && kind === "google" ? null : (
          <Step number={2}>
            <p className="text-body">{t("returnAddress")}</p>
            <CopyAddress value={provider.returnAddress} />
          </Step>
        )}
        <Step number={desktop && kind === "google" ? 2 : 3}>
          <p className="text-body">{t(`${kind}.paste`)}</p>
          <FormError error={errors.form} />
          <div className="grid w-full gap-3.5 sm:grid-cols-2">
            {kind === "other" ? (
              <>
                {field("name", t("other.name"))}
                {field("issuer", t("other.issuer"), { type: "url", placeholder: "https://" })}
              </>
            ) : null}
            {field("clientId", kind === "apple" ? t("apple.clientId") : t("clientId"))}
            {kind === "apple" ? (
              <>
                {field("teamId", t("apple.teamId"))}
                <Field id="sign-in-keyId" label={t("apple.keyId")} error={errors.keyId}>
                  <input
                    id="sign-in-keyId"
                    name="keyId"
                    value={keyId}
                    onChange={(event) => setKeyId(event.target.value)}
                    required
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className={inputClass}
                    {...describedBy("sign-in-keyId", errors.keyId)}
                  />
                </Field>
                <KeyFile
                  error={errors.secret}
                  hint={t(source === "app" ? "apple.keyKept" : "apple.keyOnce")}
                  onKeyId={setKeyId}
                />
              </>
            ) : (
              secret
            )}
          </div>
          {kind === "apple" ? (
            <p className="text-caption text-muted-foreground">{t("apple.renewed")}</p>
          ) : null}
          <LeavesOut count={state.leavesOut} name={provider.name ?? t(`${kind}.title`)} />
          <Confirmed of={state} />
          <button type="submit" disabled={pending} className={buttonPrimary}>
            {pending
              ? t("trying")
              : state.leavesOut !== undefined
                ? t("saveAnyway")
                : t(source === "app" ? "save" : "tryAndTurnOn")}
          </button>
        </Step>
      </ol>
    </form>
  );
}

/** Turning a provider off without forgetting its keys, on again, and forgetting it. */
function TurnForms({
  name,
  on,
  turn,
  remove,
}: {
  name: string;
  on: boolean;
  turn: Action;
  remove: Action;
}) {
  const t = useTranslations("settings.signIn");
  const [turned, turnAction, turning] = useActionState(turn, { errors: {} });
  const [removed, removeAction, removing] = useActionState(remove, { errors: {} });
  return (
    <div className="flex flex-col gap-3 border-t pt-4">
      <FormError error={turned.errors.form ?? removed.errors.form} />
      <div className="flex flex-wrap items-start gap-2">
        <form action={turnAction} className="flex flex-col items-start gap-3">
          <input type="hidden" name="on" value={on ? "0" : "1"} />
          <LeavesOut count={turned.leavesOut} name={name} />
          <Confirmed of={turned} />
          <button type="submit" disabled={turning} className={buttonSecondary}>
            {turned.leavesOut !== undefined ? t("turnOffAnyway") : t(on ? "turnOff" : "turnOn")}
          </button>
        </form>
        {on ? null : (
          <form action={removeAction}>
            <button type="submit" disabled={removing} className={buttonDanger}>
              {t("remove")}
            </button>
          </form>
        )}
      </div>
      {on ? <p className="text-caption text-muted-foreground">{t("turnOffHint")}</p> : null}
    </div>
  );
}
