"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { PolicyFields, usePolicySummary } from "@/components/cache/policy-fields";
import type { CacheSettingsDto } from "@/lib/cache-api";
import { type PolicyFormState, policyFormOf, policyFromForm } from "@/lib/cache-policy-form";
import { createConnectionCacheClient } from "@/lib/connection-cache-client";

type State =
  | { kind: "idle" }
  | { kind: "saved" }
  | { kind: "error"; reason: "forbidden" | "other" };

/**
 * La política de caché por defecto de una conexión (ADR 0041): la que heredan sus datasets que no
 * eligieron una. Muestra cuál rige hoy y de dónde sale, y deja fijar la de la conexión o quitarla
 * (entonces rige la de la instalación). Habla con `/api/w/[slug]/connections/[id]/cache`, igual
 * que cualquier otro cliente.
 */
export function ConnectionCachePolicyForm({
  slug,
  connectionId,
  initial,
}: {
  slug: string;
  connectionId: string;
  /** Lo que ya leyó el servidor al armar la pantalla: no hace falta pedirlo de nuevo. */
  initial: CacheSettingsDto;
}) {
  const t = useTranslations("connections.cache.policy");
  const shared = useTranslations("datasets.cache.policy");
  const summarize = usePolicySummary();
  const client = useMemo(
    () => createConnectionCacheClient(slug, connectionId),
    [slug, connectionId],
  );
  const [settings, setSettings] = useState<CacheSettingsDto>(initial);
  const [form, setForm] = useState<PolicyFormState>(() => policyFormOf(initial.own));
  const [state, setState] = useState<State>({ kind: "idle" });
  const [saving, setSaving] = useState(false);

  const next = policyFromForm(form);

  return (
    <section className="flex max-w-xl flex-col gap-4" aria-labelledby="connection-cache-title">
      <div className="flex flex-col gap-1">
        <h3 id="connection-cache-title" className="text-body font-strong">
          {t("title")}
        </h3>
        <p className="text-body text-muted-foreground">{t("intro")}</p>
      </div>
      {state.kind === "error" ? (
        <p role="alert" className="text-body text-danger">
          {t(`errors.${state.reason}`)}
        </p>
      ) : null}

      <p className="text-body">
        <span className="text-muted-foreground">{t("effective")}: </span>
        {summarize(settings.effective.policy)} (
        {t(`sources.${settings.effective.source === "connection" ? "connection" : "installation"}`)}
        )
      </p>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (next === undefined) return;
          setSaving(true);
          void client.setPolicy(next).then((result) => {
            setSaving(false);
            if (!result.ok) {
              return setState({
                kind: "error",
                reason: result.code === "forbidden" ? "forbidden" : "other",
              });
            }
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
          inheritLabel={t("inherit")}
          submit={{
            saving,
            disabled: next === undefined,
            status:
              state.kind === "saved" ? (
                <span role="status" className="text-body text-muted-foreground">
                  {shared("saved")}
                </span>
              ) : null,
          }}
        />
      </form>
    </section>
  );
}
