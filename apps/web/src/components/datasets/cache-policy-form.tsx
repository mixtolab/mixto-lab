"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { InvalidateCache } from "@/components/cache/invalidate-cache";
import { PolicyFields, usePolicySummary } from "@/components/cache/policy-fields";
import { inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";
import type { CacheSettingsDto } from "@/lib/cache-api";
import { DURATION_UNITS, type DurationUnit } from "@/lib/cache-api";
import {
  type PolicyFormState,
  policyFormOf,
  policyFromForm,
  type StaleFormState,
  staleFormOf,
  staleFromForm,
  staleNotices,
} from "@/lib/cache-policy-form";
import { type DatasetClient, type ErrorKey, errorKey } from "@/lib/dataset-client";

/**
 * La política de caché del dataset: cuál rige hoy y de dónde sale, y el formulario para elegir
 * la propia. Habla con `/api/w/[slug]/datasets/[id]/cache`, igual que el agente.
 */
export function CachePolicyForm({
  client,
  datasetId,
}: {
  client: DatasetClient;
  datasetId: string;
}) {
  const t = useTranslations("datasets.cache.policy");
  const errors = useTranslations("datasets.errors");
  const [settings, setSettings] = useState<CacheSettingsDto | null>(null);
  const [form, setForm] = useState<PolicyFormState>(() => policyFormOf(null));
  const [state, setState] = useState<
    { kind: "loading" } | { kind: "idle" } | { kind: "saved" } | { kind: "error"; key: ErrorKey }
  >({ kind: "loading" });
  const [saving, setSaving] = useState(false);
  const [prewarmSaved, setPrewarmSaved] = useState(false);
  const [staleForm, setStaleForm] = useState<StaleFormState>(() => staleFormOf(null));
  const [staleState, setStaleState] = useState<"idle" | "saving" | "saved">("idle");
  const staleT = useTranslations("datasets.cache.stale");

  useEffect(() => {
    let live = true;
    void client.cacheSettings(datasetId).then((result) => {
      if (!live) return;
      if (!result.ok) return setState({ kind: "error", key: errorKey(result) });
      setSettings(result.value);
      setForm(policyFormOf(result.value.own));
      setStaleForm(staleFormOf(result.value.stale?.seconds ?? null));
      setState({ kind: "idle" });
    });
    return () => {
      live = false;
    };
  }, [client, datasetId]);

  const summarize = usePolicySummary();

  const next = policyFromForm(form);

  return (
    <section className="flex max-w-xl flex-col gap-4" aria-labelledby="cache-policy-title">
      <div className="flex flex-col gap-1">
        <h3 id="cache-policy-title" className="text-body font-strong">
          {t("title")}
        </h3>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </div>
      {state.kind === "loading" ? (
        <p role="status" className="text-body text-muted-foreground">
          {t("loading")}
        </p>
      ) : null}
      {state.kind === "error" ? (
        <p role="alert" className="text-body text-danger">
          {settings === null ? t("loadFailed") : errors(state.key)}
        </p>
      ) : null}
      {settings ? (
        <>
          <p className="text-body">
            <span className="text-muted-foreground">{t("effective")}: </span>
            {summarize(settings.effective.policy)} ({t(`sources.${settings.effective.source}`)})
          </p>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (next === undefined) return;
              setSaving(true);
              void client.setCachePolicy(datasetId, next).then((result) => {
                setSaving(false);
                if (!result.ok) return setState({ kind: "error", key: errorKey(result) });
                setSettings(result.value);
                setForm(policyFormOf(result.value.own));
                setState({ kind: "saved" });
              });
            }}
          >
            <PolicyFields
              form={form}
              onChange={(updated) => {
                setState({ kind: "idle" });
                setForm(updated);
              }}
              choiceLabel={t("choice")}
              inheritLabel={t("kinds.inherit")}
              submit={{
                saving,
                disabled: next === undefined,
                status:
                  state.kind === "saved" ? (
                    <span role="status" className="text-body text-muted-foreground">
                      {t("saved")}
                    </span>
                  ) : null,
              }}
            />
          </form>
          {settings.stale ? (
            <form
              className="flex flex-col gap-2 border-t pt-4"
              aria-labelledby="cache-stale-title"
              onSubmit={(event) => {
                event.preventDefault();
                const seconds = staleFromForm(staleForm);
                if (seconds === undefined) return;
                setStaleState("saving");
                void client.setStale(datasetId, seconds).then((result) => {
                  if (!result.ok) {
                    setStaleState("idle");
                    return setState({ kind: "error", key: errorKey(result) });
                  }
                  setSettings(result.value);
                  setStaleForm(staleFormOf(result.value.stale?.seconds ?? null));
                  setStaleState("saved");
                });
              }}
            >
              <h3 id="cache-stale-title" className="text-body font-strong">
                {staleT("title")}
              </h3>
              <p className="text-body text-muted-foreground">{staleT("body")}</p>
              <label className="flex items-center gap-2 text-body">
                <input
                  type="checkbox"
                  checked={staleForm.on}
                  disabled={!settings.stale.available && !staleForm.on}
                  onChange={(event) => {
                    setStaleState("idle");
                    setStaleForm({ ...staleForm, on: event.target.checked });
                  }}
                />
                {staleT("enable")}
              </label>
              <StaleWarnings stale={settings.stale} on={staleForm.on} />
              {staleForm.on ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-body font-emphasis">{staleT("amount")}</span>
                  <div className="flex gap-3">
                    <input
                      aria-label={staleT("amount")}
                      type="number"
                      min={1}
                      step={1}
                      value={staleForm.amount}
                      onChange={(e) => {
                        setStaleState("idle");
                        setStaleForm({ ...staleForm, amount: e.target.value });
                      }}
                      className={inputClass}
                    />
                    <select
                      aria-label={t("unit")}
                      value={staleForm.unit}
                      onChange={(e) => {
                        setStaleState("idle");
                        setStaleForm({ ...staleForm, unit: e.target.value as DurationUnit });
                      }}
                      className={inputClass}
                    >
                      {DURATION_UNITS.map(({ unit }) => (
                        <option key={unit} value={unit}>
                          {t(`units.${unit}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-caption text-muted-foreground">{staleT("limit")}</p>
                  {staleFromForm(staleForm) === undefined ? (
                    <p role="alert" className="text-body text-danger">
                      {staleT("invalid")}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  disabled={staleState === "saving" || staleFromForm(staleForm) === undefined}
                  className={buttonSecondary}
                >
                  {staleState === "saving" ? staleT("saving") : staleT("save")}
                </button>
                {staleState === "saved" ? (
                  <span role="status" className="text-body text-muted-foreground">
                    {staleT("saved")}
                  </span>
                ) : null}
              </div>
            </form>
          ) : null}
          {settings.prewarm ? (
            <div className="flex flex-col gap-2 border-t pt-4">
              <h3 className="text-body font-strong">{t("prewarm.title")}</h3>
              <p className="text-body text-muted-foreground">{t("prewarm.body")}</p>
              <label className="flex items-center gap-2 text-body">
                <input
                  type="checkbox"
                  checked={settings.prewarm.enabled}
                  // Sin valor por defecto no se puede encender (la regla es del servidor, que lo
                  // rechaza igual); apagarlo siempre se puede.
                  disabled={
                    saving || (settings.prewarm.blocked.length > 0 && !settings.prewarm.enabled)
                  }
                  onChange={(event) => {
                    setSaving(true);
                    setPrewarmSaved(false);
                    void client.setPrewarm(datasetId, event.target.checked).then((result) => {
                      setSaving(false);
                      if (!result.ok) return setState({ kind: "error", key: errorKey(result) });
                      setSettings(result.value);
                      setPrewarmSaved(true);
                    });
                  }}
                />
                {t("prewarm.enable")}
              </label>
              {prewarmSaved ? (
                <p role="status" className="text-body text-muted-foreground">
                  {t("prewarm.saved")}
                </p>
              ) : null}
              {settings.prewarm.blocked.length > 0 ? (
                <p role="alert" className="text-body text-warning">
                  {t(settings.prewarm.enabled ? "prewarm.blocked" : "prewarm.needsValues", {
                    names: settings.prewarm.blocked.join(", "),
                  })}
                </p>
              ) : settings.prewarm.enabled && !settings.prewarm.active ? (
                <p role="alert" className="text-body text-warning">
                  {t("prewarm.inactive")}
                </p>
              ) : null}
              {settings.prewarm.enabled && settings.effective.policy.kind === "none" ? (
                <p className="text-body text-muted-foreground">{t("prewarm.noCache")}</p>
              ) : null}
            </div>
          ) : null}
          <div className="border-t pt-4">
            <InvalidateCache
              scope="dataset"
              run={async () => {
                const result = await client.invalidateCache(datasetId);
                if (result.ok) return { ok: true };
                return { ok: false, reason: result.code === "forbidden" ? "forbidden" : "other" };
              }}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

/**
 * Lo que la pantalla le avisa a quien enciende "servir y refrescar" (`staleNotices`): si la fuente
 * no lo permite, si con la política de hoy no hace nada, y si la conexión tiene umbral de aviso,
 * que los refrescos corren sin pedir confirmar (ADR 0111).
 */
export function StaleWarnings({
  stale,
  on,
}: {
  stale: NonNullable<CacheSettingsDto["stale"]>;
  on: boolean;
}) {
  const t = useTranslations("datasets.cache.stale");
  const notices = staleNotices(stale, on);
  return (
    <>
      {notices.notAvailable ? (
        <p role="alert" className="text-body text-warning">
          {t("notAvailable")}
        </p>
      ) : null}
      {notices.unconfirmedReads ? (
        <p role="alert" data-testid="stale-unconfirmed-reads" className="text-body text-warning">
          {t("unconfirmedReads")}
        </p>
      ) : null}
      {notices.noEffect ? <p className="text-body text-muted-foreground">{t("noEffect")}</p> : null}
    </>
  );
}
