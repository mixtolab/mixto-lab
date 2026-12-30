"use client";

import type { ToolScope } from "@mixto/tools";
import { textAreaClass } from "@mixto/ui";
import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useActionState, useId, useState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { buttonDanger, buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { agentAuthorization, agentClientConfig } from "@/lib/agent-connection";
import { copyAddress } from "@/lib/viewer/share";
import type { AgentKeyState, FormState } from "../actions";

type Action<S> = (state: S, form: FormData) => Promise<S>;

/** From the narrowest to the widest: each one includes the previous one. */
const SCOPES = ["structure", "data", "drafts"] as const satisfies readonly ToolScope[];

/**
 * A value to take elsewhere, with its button. Without a clipboard (an installation without https has
 * none) it says so, and the value is there to be selected.
 */
function CopyValue({
  label,
  value,
  block = false,
}: {
  label: string;
  value: string;
  block?: boolean;
}) {
  const t = useTranslations("settings.agents.keys");
  const id = useId();
  // What was copied, not a yes or no: with another value on screen it stops saying "copied".
  const [outcome, setOutcome] = useState<{ value: string; copied: boolean } | null>(null);
  const said = outcome?.value === value ? outcome : null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <label htmlFor={id} className="text-body font-emphasis">
          {label}
        </label>
        <button
          type="button"
          aria-label={t("copyLabel", { what: label })}
          className={buttonSecondary}
          onClick={async () => {
            const result = await copyAddress(navigator.clipboard, value);
            setOutcome({ value, copied: result === "copied" });
          }}
        >
          {said?.copied ? (
            <Check aria-hidden className="size-4" />
          ) : (
            <Copy aria-hidden className="size-4" />
          )}
          <span className="ml-2">{said?.copied ? t("copied") : t("copy")}</span>
        </button>
      </div>
      {block ? (
        <textarea
          id={id}
          readOnly
          rows={value.split("\n").length}
          wrap="off"
          spellCheck={false}
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className={`${textAreaClass} resize-none font-mono`}
        />
      ) : (
        <input
          id={id}
          readOnly
          autoComplete="off"
          spellCheck={false}
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className={`${inputClass} font-mono`}
        />
      )}
      <p role="status" className="text-caption text-muted-foreground empty:hidden">
        {said && !said.copied ? t("copyByHand") : ""}
      </p>
    </div>
  );
}

/**
 * Connect an agent (ADR 0317): the form of the key, the key once and only once, and what to paste in
 * the agent. While the key is on screen the instructions already carry it.
 *
 * `identify` is the box that asks to confirm who one is: with it, the form is not there. What was
 * typed stays here, so it comes back if the confirmation ran out halfway.
 */
export function ConnectAgent({
  action,
  identify,
  address,
  terms,
  defaultTerm,
}: {
  action: Action<AgentKeyState>;
  identify: ReactNode | null;
  address: string;
  terms: readonly number[];
  defaultTerm: number;
}) {
  const t = useTranslations("settings.agents.keys");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ToolScope>("drafts");
  const [term, setTerm] = useState(String(defaultTerm));
  const [putAway, setPutAway] = useState<string | null>(null);
  const created = state.created && state.created.id !== putAway ? state.created : null;
  const { errors } = state;
  const shown = created?.key ?? t("placeholder");

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {created ? (
        <div className="flex flex-col gap-3 rounded-theme border bg-muted p-4">
          <p role="status" className="text-body">
            {t.rich("created", { name: created.name, isolate: (chunks) => <bdi>{chunks}</bdi> })}
          </p>
          <CopyValue label={t("key")} value={created.key} />
          <div>
            <button
              type="button"
              className={buttonSecondary}
              onClick={() => {
                setPutAway(created.id);
                setName("");
              }}
            >
              {t("putAway")}
            </button>
          </div>
        </div>
      ) : identify ? (
        identify
      ) : (
        <form action={formAction} className="flex flex-col gap-6" noValidate>
          <FormError error={errors.form} />
          <Field id="agent-key-name" label={t("name")} hint={t("nameHint")} error={errors.name}>
            <input
              id="agent-key-name"
              name="name"
              type="text"
              required
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={inputClass}
              {...describedBy("agent-key-name", errors.name, t("nameHint"))}
            />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-body font-emphasis">{t("scope")}</legend>
            {SCOPES.map((one) => (
              <label key={one} className="flex items-start gap-2 text-body">
                <input
                  type="radio"
                  name="scope"
                  value={one}
                  className="mt-1"
                  checked={scope === one}
                  onChange={() => setScope(one)}
                />
                <span className="flex flex-col">
                  <span>{t(`scopes.${one}`)}</span>
                  <span className="text-caption text-muted-foreground">
                    {t(`scopeHints.${one}`)}
                  </span>
                </span>
              </label>
            ))}
            {errors.scope ? <FormError error={errors.scope} /> : null}
          </fieldset>
          <Field
            id="agent-key-term"
            label={t("term")}
            hint={t("termHint")}
            error={errors.expiresInDays}
          >
            <select
              id="agent-key-term"
              name="expiresInDays"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              className={inputClass}
              {...describedBy("agent-key-term", errors.expiresInDays, t("termHint"))}
            >
              {terms.map((days) => (
                <option key={days} value={days}>
                  {t("days", { days })}
                </option>
              ))}
            </select>
          </Field>
          <div>
            <button type="submit" disabled={pending} className={buttonPrimary}>
              {pending ? t("creating") : t("create")}
            </button>
          </div>
        </form>
      )}

      <section aria-labelledby="agent-guide" className="flex flex-col gap-4 border-t pt-6">
        <div className="flex flex-col gap-1">
          <h3 id="agent-guide" className="text-body font-strong">
            {t("guide.title")}
          </h3>
          <p className="text-body text-muted-foreground">{t("guide.intro")}</p>
        </div>
        <ol className="flex list-decimal flex-col gap-5 pl-5 text-body">
          <li className="min-w-0">
            <p>{t("guide.add")}</p>
          </li>
          <li className="flex-col gap-3">
            <p className="mb-3">{t("guide.paste")}</p>
            <CopyValue block label={t("guide.config")} value={agentClientConfig(address, shown)} />
            <div className="mt-4 flex flex-col gap-3">
              <p>{t("guide.fields")}</p>
              <CopyValue label={t("guide.address")} value={address} />
              <CopyValue
                label={t("guide.header", { header: "Authorization" })}
                value={agentAuthorization(shown)}
              />
            </div>
          </li>
          <li>
            <p>{t("guide.try")}</p>
          </li>
        </ol>
        <p className="text-caption text-muted-foreground">{t("guide.reach")}</p>
      </section>
    </div>
  );
}

/** Revoke a key. It asks for a second confirmation: the agent is left out at once. */
export function RevokeKey({
  grantId,
  name,
  action,
}: {
  grantId: string;
  name: string;
  action: Action<FormState>;
}) {
  const t = useTranslations("settings.agents.keys");
  const [state, formAction, pending] = useActionState(action, { errors: {} });
  const [confirming, setConfirming] = useState(false);
  return (
    <form action={formAction} className="flex shrink-0 flex-col gap-2 sm:items-end">
      <input type="hidden" name="grantId" value={grantId} />
      {confirming ? (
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
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          aria-label={t("revokeLabel", { name })}
          className={buttonSecondary}
        >
          {t("revoke")}
        </button>
      )}
      <FormError error={state.errors.form} />
    </form>
  );
}
