"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import {
  type CachePolicyDto,
  DURATION_UNITS,
  type DurationUnit,
  splitDuration,
} from "@/lib/cache-api";
import { POLICY_KINDS, type PolicyFormState, type PolicyKind } from "@/lib/cache-policy-form";

/** "holds 15 minutes", "no cache"…: a policy said in words. */
export function usePolicySummary(): (policy: CachePolicyDto) => string {
  const t = useTranslations("datasets.cache.policy");
  return (policy) => {
    switch (policy.kind) {
      case "duration": {
        const { amount, unit } = splitDuration(policy.seconds);
        return t("summary.duration", { amount, unit: t(`units.${unit}`) });
      }
      case "daily_at":
        return t("summary.daily_at", { time: policy.time });
      default:
        return t(`summary.${policy.kind}`);
    }
  };
}

/**
 * The fields of a cache policy: which type, and its amount or its time. The dataset and the
 * connection share them; each one sets how it calls "inherit" and the choice, because inheriting
 * means different things (the dataset inherits from its connection; the connection, from the
 * installation).
 */
export function PolicyFields({
  form,
  onChange,
  choiceLabel,
  inheritLabel,
  submit,
}: {
  form: PolicyFormState;
  onChange: (form: PolicyFormState) => void;
  choiceLabel: string;
  inheritLabel: string;
  /** The save button and what goes with it. */
  submit: { saving: boolean; disabled: boolean; status?: ReactNode };
}) {
  const t = useTranslations("datasets.cache.policy");
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="cache-kind" className="text-body font-emphasis">
          {choiceLabel}
        </label>
        <select
          id="cache-kind"
          value={form.kind}
          onChange={(e) => onChange({ ...form, kind: e.target.value as PolicyKind })}
          className={inputClass}
        >
          {POLICY_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind === "inherit" ? inheritLabel : t(`kinds.${kind}`)}
            </option>
          ))}
        </select>
      </div>
      {form.kind === "duration" ? (
        <div className="flex gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cache-amount" className="text-body font-emphasis">
              {t("amount")}
            </label>
            <input
              id="cache-amount"
              type="number"
              min={1}
              step={1}
              value={form.amount}
              onChange={(e) => onChange({ ...form, amount: e.target.value })}
              className={inputClass}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cache-unit" className="text-body font-emphasis">
              {t("unit")}
            </label>
            <select
              id="cache-unit"
              value={form.unit}
              onChange={(e) => onChange({ ...form, unit: e.target.value as DurationUnit })}
              className={inputClass}
            >
              {DURATION_UNITS.map(({ unit }) => (
                <option key={unit} value={unit}>
                  {t(`units.${unit}`)}
                </option>
              ))}
            </select>
          </div>
        </div>
      ) : null}
      {form.kind === "daily_at" ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="cache-time" className="text-body font-emphasis">
            {t("time")}
          </label>
          <input
            id="cache-time"
            type="time"
            value={form.time}
            onChange={(e) => onChange({ ...form, time: e.target.value })}
            className={inputClass}
          />
          <p className="text-caption text-muted-foreground">{t("timeHint")}</p>
        </div>
      ) : null}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={submit.saving || submit.disabled} className={buttonPrimary}>
          {submit.saving ? t("saving") : t("save")}
        </button>
        {submit.status}
      </div>
    </>
  );
}
