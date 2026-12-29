"use client";

import {
  AGENT_EXTREMES,
  AGENT_OUTPUT_LEVELS,
  type AgentExtremes,
  type AgentOutputLevel,
  type AgentSummaryRule,
} from "@mixto/core";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field, inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";
import { agentSummaryDto } from "@/lib/connection-api";

const INHERIT = "inherit";
type Choice = AgentOutputLevel | typeof INHERIT;

const CHOICES: readonly Choice[] = [INHERIT, ...AGENT_OUTPUT_LEVELS.toReversed()];

/**
 * What an agent receives of the data of a connection (ADR 0271). Whoever administers it chooses it;
 * without choosing the level, that of the installation holds, which the option names. With «solo
 * cifras resumidas» they also choose what counts as summarized.
 */
export function AgentOutputForm({
  slug,
  connectionId,
  initial,
  installation,
}: {
  slug: string;
  connectionId: string;
  initial: AgentSummaryRule & { readonly level: AgentOutputLevel | null };
  installation: AgentOutputLevel;
}) {
  const t = useTranslations("connections.agentOutput");
  const [choice, setChoice] = useState<Choice>(initial.level ?? INHERIT);
  const [minRows, setMinRows] = useState(String(initial.minRows));
  const [extremes, setExtremes] = useState<AgentExtremes>(initial.extremes);
  const [invalid, setInvalid] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const level = choice === INHERIT ? installation : choice;

  async function save() {
    // What is not in view is not sent: a half-written number does not hold back another level.
    const summary =
      level === "aggregates"
        ? agentSummaryDto.safeParse({
            minRows: /^[0-9]+$/.test(minRows.trim()) ? Number(minRows) : null,
            extremes,
          })
        : null;
    setInvalid(summary?.success === false);
    if (summary?.success === false) return setState("idle");
    setState("saving");
    const result = await callApi(
      `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}`,
      {
        method: "PATCH",
        body: {
          agentOutput: choice === INHERIT ? null : choice,
          ...(summary === null ? {} : { agentSummary: summary.data }),
        },
      },
    );
    setState(result.ok ? "saved" : "failed");
  }

  return (
    <form
      className="@container flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-body text-muted-foreground">{t("intro")}</p>
      <Field id="agent-output" label={t("label")} hint={t(`hints.${level}`)}>
        <select
          id="agent-output"
          value={choice}
          onChange={(event) => {
            const picked = CHOICES.find((option) => option === event.target.value);
            if (picked === undefined) return;
            setState("idle");
            setChoice(picked);
          }}
          className={inputClass}
        >
          {CHOICES.map((option) => (
            <option key={option} value={option}>
              {option === INHERIT
                ? t("inherit", { level: t(`levels.${installation}`) })
                : t(`levels.${option}`)}
            </option>
          ))}
        </select>
      </Field>
      {level === "aggregates" ? (
        <div className="grid gap-4 @xl:grid-cols-2">
          <Field
            id="agent-min-rows"
            label={t("minRows")}
            hint={t("minRowsHint")}
            error={invalid ? "invalid" : undefined}
          >
            <input
              id="agent-min-rows"
              inputMode="numeric"
              value={minRows}
              onChange={(event) => {
                setState("idle");
                setMinRows(event.target.value);
              }}
              className={inputClass}
            />
          </Field>
          <Field id="agent-extremes" label={t("extremes")} hint={t("extremesHint")}>
            <select
              id="agent-extremes"
              value={extremes}
              onChange={(event) => {
                const picked = AGENT_EXTREMES.find((option) => option === event.target.value);
                if (picked === undefined) return;
                setState("idle");
                setExtremes(picked);
              }}
              className={inputClass}
            >
              {AGENT_EXTREMES.map((option) => (
                <option key={option} value={option}>
                  {t(`extremesOptions.${option}`)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      ) : null}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={state === "saving"} className={buttonPrimary}>
          {state === "saving" ? t("saving") : t("save")}
        </button>
        {state === "saved" ? (
          <p role="status" className="text-body text-success">
            {t("saved")}
          </p>
        ) : null}
        {state === "failed" ? (
          <p role="alert" className="text-body text-danger">
            {t("failed")}
          </p>
        ) : null}
      </div>
    </form>
  );
}
