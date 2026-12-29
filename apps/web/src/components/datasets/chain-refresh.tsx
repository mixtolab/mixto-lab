"use client";

import { nextRefreshStep, type RefreshOutcome } from "@mixto/core";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { buttonSecondary } from "@/components/state-panel";
import type { ChainDatasetDto } from "@/lib/dataset-api";
import { dependencyMap } from "@/lib/dataset-chain";
import {
  type ApiFailure,
  type DatasetClient,
  errorKey,
  type ReadConfirmationAsk,
  type SavedProgressDto,
} from "@/lib/dataset-client";
import type { SavedDatasetDto } from "@/lib/saved-api";
import { useAppFormat } from "@/lib/use-format";
import { ReadConfirmNotice } from "./estimate-notice";

interface Waiting {
  datasetId: string;
  ask: ReadConfirmationAsk;
}

/**
 * Refreshes several datasets in order, each source before whoever reads it (ADR 0275). A failure
 * leaves unrefreshed only what depends on the one that failed. Each one is asked through its own
 * route, so its permissions, limits and read warning hold.
 */
export function ChainRefresh({
  client,
  datasetId,
  chain,
  order,
  disabled,
  onSaved,
  onRunning,
  reload,
}: {
  client: DatasetClient;
  datasetId: string;
  chain: readonly ChainDatasetDto[];
  order: readonly string[];
  disabled: boolean;
  onSaved: (saved: SavedDatasetDto) => void;
  onRunning: (running: boolean) => void;
  reload: () => Promise<void>;
}) {
  const t = useTranslations("datasets.chain.refresh");
  const errors = useTranslations("datasets.errors");
  const format = useAppFormat();
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, RefreshOutcome>>(new Map());
  const [failures, setFailures] = useState<ReadonlyMap<string, ApiFailure>>(new Map());
  const [current, setCurrent] = useState<string | null>(null);
  const [progress, setProgress] = useState<SavedProgressDto | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [started, setStarted] = useState<readonly string[]>([]);
  const stop = useRef<AbortController | null>(null);
  const map = dependencyMap(chain);
  const names = new Map(chain.map((item) => [item.datasetId, item.name]));
  const { skipped } = nextRefreshStep(map, started, outcomes);

  const run = async (
    plan: readonly string[],
    done: Map<string, RefreshOutcome>,
    failed: Map<string, ApiFailure>,
    accepted?: { datasetId: string; bytesRead: number | null },
  ) => {
    const controller = new AbortController();
    stop.current = controller;
    setWaiting(null);
    onRunning(true);
    for (;;) {
      const next = nextRefreshStep(map, plan, done).next;
      if (next === null || controller.signal.aborted) break;
      setCurrent(next);
      setProgress({ phase: "waiting", rows: 0 });
      const result = await client.refreshSaved(
        next,
        accepted?.datasetId === next ? { confirmRead: { bytesRead: accepted.bytesRead } } : {},
        { signal: controller.signal, onProgress: setProgress },
      );
      if (result.ok) {
        done.set(next, "done");
        if (next === datasetId) onSaved(result.value);
      } else if (result.confirm) {
        setWaiting({ datasetId: next, ask: result.confirm });
        break;
      } else if (result.reason === "cancelled") {
        break;
      } else {
        done.set(next, "failed");
        failed.set(next, result);
      }
      setOutcomes(new Map(done));
      setFailures(new Map(failed));
    }
    setCurrent(null);
    setProgress(null);
    stop.current = null;
    onRunning(false);
    await reload();
  };

  const start = () => {
    setStarted(order);
    setOutcomes(new Map());
    setFailures(new Map());
    void run(order, new Map(), new Map());
  };
  const nameOf = (id: string) => names.get(id) ?? t("unnamed");
  const lineOf = (id: string): string => {
    const outcome = outcomes.get(id);
    if (outcome === "done") return t("done");
    if (outcome === "failed") {
      const failure = failures.get(id);
      return failure ? `${t("failed")} ${errors(errorKey(failure))}` : t("failed");
    }
    if (id === current) {
      return progress === null || progress.phase === "waiting" || progress.rows === 0
        ? t("waiting")
        : t("copying", { rows: format.number(progress.rows) });
    }
    return skipped.includes(id) ? t("skipped") : t("pending");
  };

  return (
    <div className="flex flex-col gap-3">
      {started.length > 0 ? (
        <ol aria-label={t("list")} aria-live="polite" className="flex flex-col gap-1 text-body">
          {started.map((id) => (
            <li key={id} className="flex flex-wrap gap-x-2">
              <span className="font-emphasis">{nameOf(id)}</span>
              <span
                className={outcomes.get(id) === "failed" ? "text-danger" : "text-muted-foreground"}
              >
                {lineOf(id)}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {waiting ? (
        <ReadConfirmNotice
          ask={waiting.ask}
          onConfirm={() =>
            void run(started, new Map(outcomes), new Map(failures), {
              datasetId: waiting.datasetId,
              bytesRead: waiting.ask.estimatedBytesRead,
            })
          }
          onCancel={() => {
            // Not accepting the read leaves that one unrefreshed, and what depends on it.
            const done = new Map(outcomes).set(waiting.datasetId, "failed");
            setOutcomes(done);
            void run(started, done, new Map(failures));
          }}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={buttonSecondary}
          disabled={disabled || current !== null || waiting !== null}
          onClick={start}
        >
          {current !== null ? t("running") : t("now", { count: order.length })}
        </button>
        {current !== null ? (
          <button type="button" className={buttonSecondary} onClick={() => stop.current?.abort()}>
            {t("stop")}
          </button>
        ) : null}
      </div>
      {current !== null ? (
        <p className="text-caption text-muted-foreground">{t("keepOpen")}</p>
      ) : null}
    </div>
  );
}
