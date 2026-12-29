"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Field, inputClass } from "@/components/forms/field";
import { buttonPrimary } from "@/components/state-panel";
import { callApi } from "@/lib/api-client";

/** The query limits of a connection: each one, empty, leaves that of the installation. */
export interface QueryLimitValues {
  maxRows: number | null;
  timeoutSeconds: number | null;
  maxResultMb: number | null;
  maxReadGb: number | null;
  maxConcurrent: number | null;
  /** From how many estimated megabytes read the engine asks to confirm. It is not a limit. */
  confirmReadMb: number | null;
}

const FIELDS = [
  { key: "maxRows", max: 10_000_000 },
  { key: "timeoutSeconds", max: 3600 },
  { key: "maxResultMb", max: 1024 },
  { key: "maxReadGb", max: 1_000_000 },
  { key: "maxConcurrent", max: 1000 },
  { key: "confirmReadMb", max: 10_000_000 },
] as const satisfies readonly { key: keyof QueryLimitValues; max: number }[];

type Draft = Record<keyof QueryLimitValues, string>;

const toDraft = (values: QueryLimitValues): Draft => ({
  maxRows: values.maxRows === null ? "" : String(values.maxRows),
  timeoutSeconds: values.timeoutSeconds === null ? "" : String(values.timeoutSeconds),
  maxResultMb: values.maxResultMb === null ? "" : String(values.maxResultMb),
  maxReadGb: values.maxReadGb === null ? "" : String(values.maxReadGb),
  maxConcurrent: values.maxConcurrent === null ? "" : String(values.maxConcurrent),
  confirmReadMb: values.confirmReadMb === null ? "" : String(values.confirmReadMb),
});

/** A whole number from 1 to its cap, or `null` if empty; `undefined` if not valid. */
function parseLimit(text: string, max: number): number | null | undefined {
  const clean = text.trim();
  if (clean === "") return null;
  if (!/^[0-9]+$/.test(clean)) return undefined;
  const value = Number(clean);
  return value >= 1 && value <= max ? value : undefined;
}

/**
 * Lowers the limits of the queries of a connection and how many run at once against it. It never
 * raises those of the installation: whatever extra is typed stays at the ceiling.
 */
export function QueryLimitsForm({
  slug,
  connectionId,
  initial,
}: {
  slug: string;
  connectionId: string;
  initial: QueryLimitValues;
}) {
  const t = useTranslations("connections.limits");
  const [draft, setDraft] = useState<Draft>(toDraft(initial));
  const [invalid, setInvalid] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");

  async function save() {
    const parsed: Partial<QueryLimitValues> = {};
    const bad: string[] = [];
    for (const { key, max } of FIELDS) {
      const value = parseLimit(draft[key], max);
      if (value === undefined) bad.push(key);
      else parsed[key] = value;
    }
    setInvalid(bad);
    if (bad.length > 0) return setState("idle");
    setState("saving");
    const result = await callApi(
      `/api/w/${encodeURIComponent(slug)}/connections/${encodeURIComponent(connectionId)}`,
      { method: "PATCH", body: { queryLimits: parsed } },
    );
    setState(result.ok ? "saved" : "failed");
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-body text-muted-foreground">{t("intro")}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map(({ key }) => (
          <Field
            key={key}
            id={`limit-${key}`}
            label={t(`fields.${key}`)}
            hint={t(`hints.${key}`)}
            error={invalid.includes(key) ? "invalid" : undefined}
          >
            <input
              id={`limit-${key}`}
              inputMode="numeric"
              value={draft[key]}
              // The notice is not a limit of the installation: empty means it does not warn.
              placeholder={key === "confirmReadMb" ? t("noConfirm") : t("ceiling")}
              onChange={(event) => {
                setState("idle");
                setDraft((all) => ({ ...all, [key]: event.target.value }));
              }}
              className={inputClass}
            />
          </Field>
        ))}
      </div>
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
