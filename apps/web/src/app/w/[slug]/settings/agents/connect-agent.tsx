"use client";

import type { ToolScope } from "@mixto/tools";
import { cn, iconButtonClass, segmentClass, segmentedClass, textAreaClass } from "@mixto/ui";
import { Check, Copy, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { describedBy, Field, FormError, inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { agentAuthorization, agentClientConfig } from "@/lib/agent-connection";
import { REACH_LEVELS } from "@/lib/agent-reach";
import { copyAddress } from "@/lib/viewer/share";
import type { AgentKeyState } from "../actions";

/** How often the screen looks whether the agent already called, while someone waits for it. */
const LOOK_EVERY_MS = 3000;

/**
 * A value to take elsewhere, with its button. Without a clipboard (an installation without https has
 * none) it says so, and the value is there to be selected.
 */
function CopyValue({
  label,
  lead,
  value,
  block = false,
}: {
  label: string;
  /** What goes in the place of the label, which is then only for who does not see the screen. */
  lead?: ReactNode;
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
        {lead}
        <label htmlFor={id} className={lead ? "sr-only" : "text-support text-muted-foreground"}>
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
          {said?.copied ? t("copied") : t("copy")}
        </button>
      </div>
      {block ? (
        <textarea
          id={id}
          readOnly
          rows={value.split("\n").length + 1}
          wrap="off"
          spellCheck={false}
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className={`${textAreaClass} resize-none font-mono text-caption!`}
        />
      ) : (
        <input
          id={id}
          readOnly
          autoComplete="off"
          spellCheck={false}
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className={`${inputClass} font-mono text-caption!`}
        />
      )}
      <p role="status" className="text-caption text-muted-foreground empty:hidden">
        {said && !said.copied ? t("copyByHand") : ""}
      </p>
    </div>
  );
}

function Step({
  number,
  reached,
  title,
  children,
}: {
  number: number;
  reached: boolean;
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex gap-2.5 border-t px-4 py-3.5">
      <span
        aria-hidden
        className={cn(
          "inline-flex size-5 shrink-0 items-center justify-center rounded-pill text-caption font-strong",
          reached
            ? "bg-primary text-primary-foreground"
            : "border border-input-border text-muted-foreground",
        )}
      >
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h4
          className={cn(
            "text-body font-emphasis wrap-anywhere",
            !reached && "text-muted-foreground",
          )}
        >
          {title}
        </h4>
        {children}
      </div>
    </li>
  );
}

/**
 * Connect an agent in three steps (ADR 0317 and 0318): create its key, paste it and ask the agent
 * for something. The key is once and only once on screen, and the last step says when the agent got
 * in without anyone reloading.
 *
 * `identify` is the box that asks to confirm who one is: with it, the form is not there. What was
 * typed stays here, so it comes back if the confirmation ran out halfway.
 */
export function ConnectAgent({
  state,
  submit,
  pending,
  identify,
  address,
  terms,
  defaultTerm,
  enabled,
  arrivals,
  onClose,
}: {
  /** The answer of creating the key: it brings the key, or what does not hold of the form. */
  state: AgentKeyState;
  submit: (form: FormData) => void;
  pending: boolean;
  identify: ReactNode | null;
  address: string;
  terms: readonly number[];
  defaultTerm: number;
  /** Agents are turned on. */
  enabled: boolean;
  /** The first thing each key that already called asked for, readable. */
  arrivals: Readonly<Record<string, string>>;
  /** Null if there is nothing behind the panel. */
  onClose: (() => void) | null;
}) {
  const t = useTranslations("settings.agents.keys");
  const router = useRouter();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ToolScope>("drafts");
  const [term, setTerm] = useState(String(defaultTerm));
  const [way, setWay] = useState<"file" | "fields">("file");
  const paste = useRef<HTMLDivElement>(null);
  const { created, errors } = state;
  const createdId = created?.id;
  const arrived = createdId === undefined ? undefined : arrivals[createdId];
  const waiting = createdId !== undefined && enabled && arrived === undefined;

  useEffect(() => {
    if (createdId === undefined) return;
    // The button that had the focus is gone: it goes on to what has to be copied.
    paste.current?.focus();
  }, [createdId]);

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [waiting, router]);

  const ways = (
    <fieldset className={`${segmentedClass()} self-start max-md:h-touch`}>
      <legend className="sr-only">{t("how")}</legend>
      {(["file", "fields"] as const).map((one) => (
        <button
          key={one}
          type="button"
          aria-pressed={way === one}
          onClick={() => setWay(one)}
          className={segmentClass(way === one)}
        >
          {t(one)}
        </button>
      ))}
    </fieldset>
  );

  return (
    <section aria-label={t("title")}>
      <div className="flex items-start justify-between gap-3 px-4 py-3.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-body-large font-strong">{t("title")}</h3>
          {created ? null : <p className="text-support text-muted-foreground">{t("intro")}</p>}
        </div>
        {onClose ? (
          <button
            type="button"
            aria-label={t("close")}
            onClick={onClose}
            className={iconButtonClass("ghost")}
          >
            <X aria-hidden className="size-4" />
          </button>
        ) : null}
      </div>
      <ol>
        <Step
          number={1}
          reached
          title={
            created
              ? t.rich("summary", {
                  name: created.name,
                  scope: t(`scopes.${scope}`),
                  days: Number(term),
                  isolate: (chunks) => <bdi>{chunks}</bdi>,
                })
              : t("stepCreate")
          }
        >
          {created ? null : (
            <>
              {identify ?? (
                <form action={submit} className="flex flex-col gap-4" noValidate>
                  <FormError error={errors.form} />
                  <Field id="agent-key-name" label={t("name")} error={errors.name}>
                    <input
                      id="agent-key-name"
                      name="name"
                      type="text"
                      required
                      autoComplete="off"
                      placeholder={t("namePlaceholder")}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      className={inputClass}
                      {...describedBy("agent-key-name", errors.name)}
                    />
                  </Field>
                  <ReachPicker value={scope} onChange={setScope} error={errors.scope} />
                  <Field id="agent-key-term" label={t("term")} error={errors.expiresInDays}>
                    <select
                      id="agent-key-term"
                      name="expiresInDays"
                      value={term}
                      onChange={(event) => setTerm(event.target.value)}
                      className={inputClass}
                      {...describedBy("agent-key-term", errors.expiresInDays)}
                    >
                      {terms.map((days) => (
                        <option key={days} value={days}>
                          {t("days", { days })}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {enabled ? null : (
                    <p
                      role="status"
                      data-testid="agents-off-warning"
                      className="text-support text-warning"
                    >
                      {t("doorOff")}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={pending}
                    className={`${buttonPrimary} self-start`}
                  >
                    {pending ? t("creating") : t("create")}
                  </button>
                </form>
              )}
              <p className="text-caption text-muted-foreground">{t("works")}</p>
            </>
          )}
        </Step>
        <Step number={2} reached={created !== undefined} title={t("stepPaste")}>
          {created ? (
            <div ref={paste} tabIndex={-1} className="flex flex-col gap-3 outline-none">
              <p role="status" className="text-support text-warning">
                {t("seenOnce")}
              </p>
              {way === "file" ? (
                <>
                  <CopyValue
                    block
                    label={t("config")}
                    lead={ways}
                    value={agentClientConfig(address, created.key)}
                  />
                  <p className="text-caption text-muted-foreground">{t("fileHint")}</p>
                </>
              ) : (
                <>
                  {ways}
                  <CopyValue label={t("address")} value={address} />
                  <CopyValue
                    label={t("header", { header: "Authorization" })}
                    value={agentAuthorization(created.key)}
                  />
                  <p className="text-caption text-muted-foreground">{t("fieldsHint")}</p>
                </>
              )}
            </div>
          ) : null}
        </Step>
        <Step number={3} reached={created !== undefined} title={t("stepAsk")}>
          {created ? (
            <>
              <p
                role="status"
                data-testid="agent-arrival"
                className={cn(
                  "flex items-center gap-2 text-support",
                  !enabled && arrived === undefined && "text-warning",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-2 shrink-0 rounded-pill",
                    arrived !== undefined
                      ? "bg-success"
                      : enabled
                        ? "animate-pulse bg-primary"
                        : "bg-warning",
                  )}
                />
                {arrived !== undefined
                  ? t("arrived", { tool: arrived })
                  : t(enabled ? "waiting" : "waitingOff")}
              </p>
              {waiting ? (
                <p className="text-caption text-muted-foreground">{t("waitingHint")}</p>
              ) : null}
              {arrived !== undefined && onClose ? (
                <button type="button" onClick={onClose} className={`${buttonSecondary} self-start`}>
                  {t("done")}
                </button>
              ) : null}
            </>
          ) : null}
        </Step>
      </ol>
    </section>
  );
}

/** How far the key may go: the same track of the list, chosen up to a point. */
function ReachPicker({
  value,
  onChange,
  error,
}: {
  value: ToolScope;
  onChange: (scope: ToolScope) => void;
  error: string | undefined;
}) {
  const t = useTranslations("settings.agents.keys");
  const id = useId();
  const chosen = REACH_LEVELS.indexOf(value);
  return (
    <fieldset aria-describedby={id} className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-body font-emphasis">{t("scope")}</legend>
      <div className="grid h-9 grid-cols-3 rounded-theme outline-1 -outline-offset-1 outline-input-border outline-dashed max-md:h-touch">
        {REACH_LEVELS.map((level, index) => (
          <label
            key={level}
            className={cn(
              "relative flex cursor-pointer items-center justify-center px-1 text-center text-support motion-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
              index === chosen
                ? "rounded-r-theme bg-primary font-emphasis text-primary-foreground"
                : index < chosen
                  ? "bg-primary/14"
                  : "text-muted-foreground",
              index === 0 && "rounded-l-theme",
            )}
          >
            <input
              type="radio"
              name="scope"
              value={level}
              checked={value === level}
              onChange={() => onChange(level)}
              className="absolute inset-0 cursor-pointer appearance-none outline-none"
            />
            {t(`scopes.${level}`)}
          </label>
        ))}
      </div>
      <p id={id} className="text-caption text-muted-foreground">
        {t(`scopeHints.${value}`)}
      </p>
      {error ? <FormError error={error} /> : null}
    </fieldset>
  );
}
