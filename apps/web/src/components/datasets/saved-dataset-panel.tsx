"use client";

import { REFRESH_SCOPES, type RefreshScope, SAVED_DATASET_FALLBACKS } from "@mixto/core";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonPrimary, buttonSecondary } from "@/components/state-panel";
import { DURATION_UNITS, type DurationUnit } from "@/lib/cache-api";
import type { ChainDatasetDto } from "@/lib/dataset-api";
import { refreshPlan } from "@/lib/dataset-chain";
import {
  type ApiFailure,
  type DatasetClient,
  errorKey,
  type ReadConfirmationAsk,
  runErrorKey,
  type SavedProgressDto,
} from "@/lib/dataset-client";
import type { SavedDatasetDto, SavedRefreshInput } from "@/lib/saved-api";
import {
  type SavedFormField,
  type SavedFormState,
  savedFormOf,
  savedFromForm,
} from "@/lib/saved-form";
import { useAppFormat } from "@/lib/use-format";
import { type TabDraftState, useTabDraft } from "@/lib/use-tab-draft";
import { ChainRefresh } from "./chain-refresh";
import { ReadConfirmNotice } from "./estimate-notice";
import { RunFailureList } from "./run-info";

/** How often a refresh another person or another window asked for is looked at again. */
const WATCH_MS = 3000;

/**
 * A saved dataset (ADR 0269): choose whether it is queried live or from a copy, with which limits
 * and how often it is expected up to date; see the copy there is and refresh it. It talks to
 * `/api/w/[slug]/datasets/[id]/saved`, the same as the agent.
 */
export function SavedDatasetPanel({
  client,
  datasetId,
  chain,
  derived,
  onSettingsSaved,
  draft,
}: {
  client: DatasetClient;
  datasetId: string;
  /** The workspace datasets and what each one reads. `null`: not known yet. */
  chain: readonly ChainDatasetDto[] | null;
  /** It reads from other datasets, not from a connection (ADR 0275). */
  derived: boolean;
  /** Changing the mode changes which datasets enter a chain. */
  onSettingsSaved: () => void;
  draft?: TabDraftState<SavedFormState>;
}) {
  const t = useTranslations("datasets.saved");
  const [saved, setSaved] = useState<SavedDatasetDto | null>(null);
  const [failed, setFailed] = useState(false);
  /**
   * This panel asked for the refresh in progress: its progress arrives through the response, not by
   * asking.
   */
  const [mine, setMine] = useState(false);

  const load = useCallback(async () => {
    const result = await client.saved(datasetId);
    setFailed(!result.ok);
    if (result.ok) setSaved(result.value);
  }, [client, datasetId]);

  useEffect(() => {
    void load();
  }, [load]);

  const watching = saved?.refreshing != null && !mine;
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void load(), WATCH_MS);
    return () => clearInterval(timer);
  }, [watching, load]);

  return (
    <section className="flex max-w-xl flex-col gap-6" aria-labelledby="saved-title">
      <div className="flex flex-col gap-1">
        <h3 id="saved-title" className="text-body font-strong">
          {t("title")}
        </h3>
        <p className="text-body text-muted-foreground">{t(derived ? "introDerived" : "intro")}</p>
      </div>
      {saved === null && !failed ? (
        <p role="status" className="text-body text-muted-foreground">
          {t("loading")}
        </p>
      ) : null}
      {saved === null && failed ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-body text-danger">
            {t("loadFailed")}
          </p>
          <button type="button" className={buttonSecondary} onClick={() => void load()}>
            {t("retry")}
          </button>
        </div>
      ) : null}
      {saved ? (
        <>
          {saved.mayChange ? null : (
            <p role="note" className="text-body text-muted-foreground">
              {t(derived ? "restrictedDerived" : "restricted")}
            </p>
          )}
          <SavedForm
            client={client}
            datasetId={datasetId}
            saved={saved}
            onSaved={(next) => {
              setSaved(next);
              onSettingsSaved();
            }}
            derived={derived}
            draft={draft}
          />
          {saved.settings.enabled ? (
            <SavedCopyState
              client={client}
              datasetId={datasetId}
              saved={saved}
              onChange={setSaved}
              onRunning={setMine}
              reload={load}
              chain={chain}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** Why the published version cannot be saved, with the names that prevent it. */
function BlockersNotice({ blockers }: { blockers: SavedDatasetDto["blockers"] }) {
  const t = useTranslations("datasets.saved.blockers");
  return (
    <>
      {blockers.variables.length > 0 ? (
        <p role="alert" className="text-body text-warning">
          {t("variables", { names: blockers.variables.join(", ") })}
        </p>
      ) : null}
      {blockers.parameters.length > 0 ? (
        <p role="alert" className="text-body text-warning">
          {t("parameters", { names: blockers.parameters.join(", ") })}
        </p>
      ) : null}
    </>
  );
}

function SavedForm({
  client,
  datasetId,
  saved,
  onSaved,
  derived,
  draft,
}: {
  client: DatasetClient;
  datasetId: string;
  saved: SavedDatasetDto;
  onSaved: (saved: SavedDatasetDto) => void;
  derived: boolean;
  draft: TabDraftState<SavedFormState> | undefined;
}) {
  const t = useTranslations("datasets.saved");
  const errors = useTranslations("datasets.errors");
  const units = useTranslations("datasets.cache.policy.units");
  const format = useAppFormat();
  const [state, setState] = useState<"idle" | "saving" | "saved" | ApiFailure>("idle");
  const { ceilings, blockers } = saved;
  const blocked = blockers.parameters.length > 0 || blockers.variables.length > 0;
  const stored = savedFormOf(saved.settings);
  const tab = useTabDraft(stored, draft, (fields) => savedFromForm(fields, ceilings));
  const form = tab.form ?? stored;
  const read = savedFromForm(form, ceilings);
  const invalid = "invalid" in read ? read.invalid : [];
  const change = (part: Partial<SavedFormState>) => {
    setState("idle");
    tab.change(part);
  };
  const limit = (field: SavedFormField, label: string, hint: string, step: number | "any") => (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`saved-${field}`} className="text-body font-emphasis">
        {label}
      </label>
      <input
        id={`saved-${field}`}
        type="number"
        min={step === "any" ? 0 : 1}
        step={step}
        value={form[field]}
        placeholder={t(field === "expectedAmount" ? "expected.none" : "limits.installation")}
        aria-invalid={invalid.includes(field) || undefined}
        aria-describedby={`saved-${field}-hint`}
        onChange={(event) => change({ [field]: event.target.value })}
        className={inputClass}
      />
      <p
        id={`saved-${field}-hint`}
        className={`text-caption ${invalid.includes(field) ? "text-danger" : "text-muted-foreground"}`}
      >
        {hint}
      </p>
    </div>
  );
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!("settings" in read)) return;
        setState("saving");
        void client.setSaved(datasetId, read.settings).then((result) => {
          if (!result.ok) return setState(result);
          tab.saved(form);
          onSaved(result.value);
          setState("saved");
        });
      }}
    >
      <fieldset disabled={!saved.mayChange} className="flex flex-col gap-5">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-body font-emphasis">{t("mode.label")}</legend>
          {([false, true] as const).map((enabled) => (
            <label key={String(enabled)} className="flex items-start gap-2 text-body">
              <input
                type="radio"
                name="saved-mode"
                className="mt-1"
                checked={form.enabled === enabled}
                // Turning it on is also rejected by the server. Going back to live is always
                // possible.
                disabled={enabled && blocked && !saved.settings.enabled}
                onChange={() => change({ enabled })}
              />
              <span className="flex flex-col">
                <span>{t(enabled ? "mode.saved" : "mode.live")}</span>
                <span className="text-caption text-muted-foreground">
                  {t(
                    derived
                      ? enabled
                        ? "mode.savedHintDerived"
                        : "mode.liveHintDerived"
                      : enabled
                        ? "mode.savedHint"
                        : "mode.liveHint",
                  )}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <BlockersNotice blockers={blockers} />
        {form.enabled ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {limit(
                "maxRows",
                t("limits.rows"),
                t("limits.rowsHint", { max: format.number(ceilings.maxRows) }),
                1,
              )}
              {limit(
                "maxSize",
                t("limits.size"),
                t("limits.sizeHint", { max: format.bytes(ceilings.maxBytes) }),
                "any",
              )}
            </div>
            <p className="text-caption text-muted-foreground">
              {saved.workspaceBytesUsed === null
                ? t("limits.workspaceMax", { max: format.bytes(ceilings.workspaceBytes) })
                : t("limits.workspace", {
                    used: format.bytes(saved.workspaceBytesUsed),
                    max: format.bytes(ceilings.workspaceBytes),
                  })}
            </p>
            <div className="flex flex-col gap-1.5">
              <div className="grid grid-cols-2 items-end gap-4">
                {limit("expectedAmount", t("expected.label"), t("expected.hint"), 1)}
                <div className="flex flex-col gap-1.5 self-start">
                  <label htmlFor="saved-unit" className="text-body font-emphasis">
                    {t("expected.unit")}
                  </label>
                  <select
                    id="saved-unit"
                    value={form.expectedUnit}
                    onChange={(event) =>
                      change({ expectedUnit: event.target.value as DurationUnit })
                    }
                    className={inputClass}
                  >
                    {DURATION_UNITS.map(({ unit }) => (
                      <option key={unit} value={unit}>
                        {units(unit)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-body font-emphasis">
                {t(derived ? "fallback.labelDerived" : "fallback.label")}
              </legend>
              {SAVED_DATASET_FALLBACKS.map((fallback) => (
                <label key={fallback} className="flex items-start gap-2 text-body">
                  <input
                    type="radio"
                    name="saved-fallback"
                    className="mt-1"
                    checked={form.fallback === fallback}
                    onChange={() => change({ fallback })}
                  />
                  <span>{t(`fallback.${fallback}`)}</span>
                </label>
              ))}
            </fieldset>
          </>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            className={buttonPrimary}
            disabled={state === "saving" || invalid.length > 0}
          >
            {state === "saving" ? t("saving") : t("save")}
          </button>
          {state === "saved" ? (
            <span role="status" className="text-body text-muted-foreground">
              {t("done")}
            </span>
          ) : null}
          {typeof state === "object" ? (
            <p role="alert" className="text-body text-danger">
              {errors(errorKey(state))}
            </p>
          ) : null}
        </div>
      </fieldset>
    </form>
  );
}

/**
 * The copy there is, whether it holds and what happened with the last refresh; and the button to
 * make another.
 */
function SavedCopyState({
  client,
  datasetId,
  saved,
  onChange,
  onRunning,
  reload,
  chain,
}: {
  client: DatasetClient;
  datasetId: string;
  saved: SavedDatasetDto;
  onChange: (saved: SavedDatasetDto) => void;
  onRunning: (running: boolean) => void;
  reload: () => Promise<void>;
  chain: readonly ChainDatasetDto[] | null;
}) {
  const scopes = useTranslations("datasets.chain.refresh");
  const [scope, setScope] = useState<RefreshScope>("all");
  const t = useTranslations("datasets.saved");
  const errors = useTranslations("datasets.errors");
  const format = useAppFormat();
  const [progress, setProgress] = useState<SavedProgressDto | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [ask, setAsk] = useState<ReadConfirmationAsk | null>(null);
  const [done, setDone] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const { copy, blockers, settings } = saved;
  const blocked = blockers.parameters.length > 0 || blockers.variables.length > 0;
  // The previous one is still read only if it still holds; if not, the copy notice says what
  // happens.
  const kept = copy !== null && copy.outdated === null;
  const elsewhere = progress === null ? saved.refreshing : null;
  // Choosing the scope only makes sense if this dataset reads from others or some reads from it.
  const linked = chain !== null && refreshPlan(chain, datasetId, "all").length > 1;
  const order = chain === null || !linked ? [] : refreshPlan(chain, datasetId, scope);
  const chained = order.length > 1;
  const blockedHere = elsewhere !== null || !saved.published || blocked || !saved.mayChange;

  const refresh = async (input: SavedRefreshInput) => {
    const controller = new AbortController();
    stop.current = controller;
    setAsk(null);
    setFailure(null);
    setDone(false);
    setProgress({ phase: "waiting", rows: 0 });
    onRunning(true);
    const result = await client.refreshSaved(datasetId, input, {
      signal: controller.signal,
      onProgress: setProgress,
    });
    setProgress(null);
    onRunning(false);
    stop.current = null;
    if (result.ok) {
      setDone(true);
      return onChange(result.value);
    }
    if (result.confirm) setAsk(result.confirm);
    // Cutting it is what was asked: it is not a failure to show.
    else if (result.reason !== "cancelled") setFailure(result);
    await reload();
  };

  const rows: [string, ReactNode][] =
    copy === null
      ? []
      : [
          [
            t("copy.readAt"),
            `${format.dateTime(new Date(copy.readAt), "medium", "short")} (${format.relative(new Date(copy.readAt), new Date())})`,
          ],
          [t("copy.version"), format.number(copy.version)],
          ...(copy.rowCount === null || copy.bytes === null
            ? []
            : ([
                [t("copy.rows"), format.number(copy.rowCount)],
                [t("copy.size"), format.bytes(copy.bytes)],
              ] satisfies [string, ReactNode][])),
        ];
  return (
    <section
      aria-labelledby="saved-copy-title"
      data-testid="saved-copy"
      className="flex flex-col gap-3 border-t pt-5"
    >
      <h4 id="saved-copy-title" className="text-body font-strong">
        {t("copy.title")}
      </h4>
      {copy === null ? (
        <p className="text-body text-muted-foreground">{t(`copy.none.${settings.fallback}`)}</p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-body">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {copy?.sizesWithheld ? (
        <p className="text-caption text-muted-foreground">{t("copy.sizesWithheld")}</p>
      ) : null}
      {copy !== null && copy.outdated !== null ? (
        <p role="note" className="text-body text-warning">
          {t(`copy.outdated.${copy.outdated}`)} {t(`copy.meanwhile.${settings.fallback}`)}
        </p>
      ) : null}
      {copy !== null && copy.outdated === null && copy.behindSources ? (
        <p role="note" className="text-body text-warning">
          {t("copy.behindSources")}
        </p>
      ) : null}
      {copy !== null && copy.outdated === null && copy.late ? (
        <p role="note" className="text-body text-warning">
          {t("copy.late")}
        </p>
      ) : null}
      {saved.failure !== null && failure === null && progress === null ? (
        <p role="note" className="text-body text-danger">
          {t("failure.last", {
            when: format.dateTime(new Date(saved.failure.failedAt), "medium", "short"),
          })}{" "}
          {errors(runErrorKey(saved.failure))} {kept ? t("failure.kept") : null}
        </p>
      ) : null}
      {failure !== null ? (
        <div role="alert" className="flex flex-col gap-1 text-body text-danger">
          <p>
            {t("failure.now")} {errors(errorKey(failure))} {kept ? t("failure.kept") : null}
          </p>
          {failure.run ? <RunFailureList run={failure.run} /> : null}
        </div>
      ) : null}
      {ask ? (
        <ReadConfirmNotice
          ask={ask}
          onConfirm={() => void refresh({ confirmRead: { bytesRead: ask.estimatedBytesRead } })}
          onCancel={() => setAsk(null)}
        />
      ) : null}
      {progress !== null ? (
        <p role="status" className="text-body">
          {progress.phase === "waiting" || progress.rows === 0
            ? t("refresh.waiting")
            : t("refresh.copying", { rows: format.number(progress.rows) })}
        </p>
      ) : null}
      {elsewhere !== null ? (
        <p role="status" className="text-body">
          {t("refresh.elsewhere", {
            when: format.dateTime(new Date(elsewhere.startedAt), "medium", "short"),
          })}
        </p>
      ) : null}
      {!saved.published ? (
        <p className="text-body text-muted-foreground">{t("refresh.unpublished")}</p>
      ) : null}
      {linked ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="saved-scope" className="text-body font-emphasis">
            {scopes("scope")}
          </label>
          <select
            id="saved-scope"
            value={scope}
            onChange={(event) => {
              const next = REFRESH_SCOPES.find((item) => item === event.target.value);
              if (next) setScope(next);
            }}
            className={inputClass}
          >
            {REFRESH_SCOPES.map((item) => (
              <option key={item} value={item}>
                {scopes(`scopes.${item}`)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {chained && chain !== null ? (
        <ChainRefresh
          // With another scope, the previous list says nothing.
          key={scope}
          client={client}
          datasetId={datasetId}
          chain={chain}
          order={order}
          disabled={blockedHere}
          onSaved={onChange}
          onRunning={onRunning}
          reload={reload}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={buttonSecondary}
              disabled={progress !== null || blockedHere}
              onClick={() => void refresh({})}
            >
              {progress !== null ? t("refresh.running") : t("refresh.now")}
            </button>
            {progress !== null ? (
              <button
                type="button"
                className={buttonSecondary}
                onClick={() => stop.current?.abort()}
              >
                {t("refresh.stop")}
              </button>
            ) : null}
            {done ? (
              <span role="status" className="text-body text-muted-foreground">
                {t("refresh.done")}
              </span>
            ) : null}
          </div>
          {progress !== null ? (
            <p className="text-caption text-muted-foreground">{t("refresh.keepOpen")}</p>
          ) : null}
        </>
      )}
    </section>
  );
}
