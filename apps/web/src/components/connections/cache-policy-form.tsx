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
 * The default cache policy of a connection (ADR 0041): the one its datasets that did not choose one
 * inherit. It shows which one rules today and where it comes from, and lets you set that of the
 * connection or remove it (then that of the installation rules). It talks to
 * `/api/w/[slug]/connections/[id]/cache`, the same as any other client.
 */
export function ConnectionCachePolicyForm({
  slug,
  connectionId,
  initial,
}: {
  slug: string;
  connectionId: string;
  /** What the server already read on building the screen: there is no need to ask for it again. */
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
