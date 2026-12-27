"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { inputClass } from "@/components/forms/field";
import { buttonSecondary } from "@/components/state-panel";
import { type DatasetClient, runErrorKey } from "@/lib/dataset-client";
import {
  RUN_HISTORY_STATUSES,
  type RunHistoryItemDto,
  type RunHistoryQuery,
} from "@/lib/run-history-api";
import { useAppFormat } from "@/lib/use-format";

type Status = (typeof RUN_HISTORY_STATUSES)[number];

/** Cuántas ejecuciones trae cada página en la pestaña del editor. */
const PAGE_SIZE = 20;

type Load =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; runs: RunHistoryItemDto[]; next: string | null };

/**
 * El historial de ejecuciones de este dataset, leído de la ruta `queries/runs` (ADR 0090): la
 * misma que usará el agente, con los permisos de quien mira. Quien ve las de todas las personas
 * puede elegir entre todas y las suyas; las demás personas ven solo las suyas. `refresh` cambia
 * cuando el editor termina una ejecución: la lista se vuelve a pedir desde el principio.
 */
export function RunHistory({
  client,
  datasetId,
  currentUserId,
  refresh,
}: {
  client: DatasetClient;
  datasetId: string;
  currentUserId: string;
  refresh: number;
}) {
  const t = useTranslations("datasets.runs");
  const errors = useTranslations("datasets.errors");
  const problems = useTranslations("datasets.problems");
  const format = useAppFormat();
  const [status, setStatus] = useState<Status | "">("");
  const [who, setWho] = useState<"all" | "mine">("all");
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [scope, setScope] = useState<"all" | "own" | null>(null);
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");
  /** Cada pedido tiene su número: la respuesta de uno que ya no vale no pisa a la de otro. */
  const ticket = useRef(0);
  /** Sube con cada "Reintentar": vuelve a pedir la primera página con los mismos filtros. */
  const [attempt, setAttempt] = useState(0);

  const query = useCallback(
    (after?: string): RunHistoryQuery => ({
      datasetId,
      limit: PAGE_SIZE,
      ...(status === "" ? {} : { status }),
      ...(who === "mine" ? { userId: currentUserId } : {}),
      ...(after === undefined ? {} : { after }),
    }),
    [datasetId, status, who, currentUserId],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` y `attempt` solo marcan que hay que volver a pedir.
  useEffect(() => {
    const mine = ++ticket.current;
    setLoad({ kind: "loading" });
    setMore("idle");
    void client.runs(query()).then((response) => {
      if (mine !== ticket.current) return;
      if (!response.ok) return setLoad({ kind: "failed" });
      setScope(response.value.scope);
      setLoad({ kind: "ready", runs: response.value.runs, next: response.value.next });
    });
    return () => {
      ticket.current += 1;
    };
  }, [client, query, refresh, attempt]);

  const showMore = async () => {
    if (load.kind !== "ready" || load.next === null) return;
    const mine = ++ticket.current;
    setMore("loading");
    const response = await client.runs(query(load.next));
    if (mine !== ticket.current) return;
    if (!response.ok) return setMore("failed");
    setMore("idle");
    setLoad({
      kind: "ready",
      // Una ejecución nueva puede haber entrado entre dos páginas: no se repite una que ya está.
      runs: [
        ...load.runs,
        ...response.value.runs.filter((run) => !load.runs.some((seen) => seen.id === run.id)),
      ],
      next: response.value.next,
    });
  };

  const byline = (run: RunHistoryItemDto): string | null => {
    if (run.user === null) return t("byUnknown");
    if (run.user.id === currentUserId) return t("byYou");
    return run.user.name === null ? null : t("by", { name: run.user.name });
  };

  return (
    <section aria-label={t("title")} className="flex flex-col gap-3">
      <fieldset className="flex min-w-0 flex-wrap items-end gap-3 border-0 p-0">
        <legend className="sr-only">{t("filters.label")}</legend>
        <div className="flex flex-col gap-1">
          <label
            htmlFor="history-status"
            className="text-caption font-emphasis text-muted-foreground"
          >
            {t("filters.status")}
          </label>
          <select
            id="history-status"
            value={status}
            onChange={(e) =>
              setStatus(RUN_HISTORY_STATUSES.find((s) => s === e.target.value) ?? "")
            }
            className={`${inputClass} w-44`}
          >
            <option value="">{t("filters.allStatuses")}</option>
            {RUN_HISTORY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`statuses.${s}`)}
              </option>
            ))}
          </select>
        </div>
        {scope === "all" ? (
          <div className="flex flex-col gap-1">
            <label
              htmlFor="history-who"
              className="text-caption font-emphasis text-muted-foreground"
            >
              {t("filters.who")}
            </label>
            <select
              id="history-who"
              value={who}
              onChange={(e) => setWho(e.target.value === "mine" ? "mine" : "all")}
              className={`${inputClass} w-56`}
            >
              <option value="all">{t("filters.everyone")}</option>
              <option value="mine">{t("filters.mine")}</option>
            </select>
          </div>
        ) : null}
      </fieldset>

      {load.kind === "loading" ? (
        <p role="status" className="text-body text-muted-foreground">
          {t("loading")}
        </p>
      ) : null}
      {load.kind === "failed" ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-body text-danger">
          <span>{t("loadFailed")}</span>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className={`${buttonSecondary} h-8 px-3`}
          >
            {t("retry")}
          </button>
        </div>
      ) : null}
      {load.kind === "ready" && load.runs.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("none")}</p>
      ) : null}
      {load.kind === "ready" && load.runs.length > 0 ? (
        <ul aria-label={t("list")} className="flex flex-col divide-y rounded-theme border">
          {load.runs.map((run) => {
            const by = byline(run);
            return (
              <li key={run.id} className="flex flex-col gap-1 p-3 text-body">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="text-muted-foreground">
                    {format.dateTime(new Date(run.at), "short", "medium")}
                  </span>
                  <span>
                    {run.datasetVersion === null
                      ? t("draftRun")
                      : t("version", { number: run.datasetVersion })}
                  </span>
                  <span>{t(`origin.${run.origin}`)}</span>
                  {by === null ? null : <span className="text-muted-foreground">{by}</span>}
                  {run.readUnconfirmed ? (
                    <span className="text-muted-foreground">{t("readUnconfirmed")}</span>
                  ) : null}
                  {run.status === "succeeded" && run.sizesWithheld && run.rowCount === null ? (
                    // Las filas que recibió otra persona no se le cuentan a quien tiene una
                    // restricción de filas: se dice, en vez de mostrar un cero.
                    <span>
                      {t("okSummaryWithheld", {
                        duration: format.duration(run.durationMs, "milliseconds"),
                        origin: t(`origins.${run.fromCache ? "cache" : "source"}`),
                      })}
                    </span>
                  ) : run.status === "succeeded" ? (
                    <span>
                      {t("okSummary", {
                        rows: run.rowCount ?? 0,
                        duration: format.duration(run.durationMs, "milliseconds"),
                        origin: t(`origins.${run.fromCache ? "cache" : "source"}`),
                      })}
                      {run.truncatedBy === null ? "" : ` (${t("truncated")})`}
                    </span>
                  ) : (
                    <span className={run.status === "failed" ? "text-danger" : ""}>
                      {t(`statuses.${run.status}`)}
                      {" · "}
                      {t("failedIn", { duration: format.duration(run.durationMs, "milliseconds") })}
                    </span>
                  )}
                </div>
                {run.error === null ? null : (
                  <div className="flex flex-col gap-0.5 text-danger">
                    <span>{errors(runErrorKey(run.error))}</span>
                    {run.error.sourceMessage === null ? null : (
                      <span className="break-words">
                        {problems("sourceMessage", { message: run.error.sourceMessage })}
                        {run.error.sourceMessageTruncated ? ` ${t("sourceMessageCut")}` : ""}
                      </span>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {load.kind === "ready" && load.next !== null ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={more === "loading"}
            onClick={() => void showMore()}
            className={`${buttonSecondary} h-8 px-3`}
          >
            {more === "loading" ? t("loadingMore") : t("more")}
          </button>
          {more === "failed" ? (
            <span role="alert" className="text-body text-danger">
              {t("loadFailed")}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
