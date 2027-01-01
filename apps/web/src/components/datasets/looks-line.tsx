"use client";

/**
 * In the line over the rows, while only some of them are looked at (ADR 0392): which ones, how many
 * there are and of how many, and what can be done with them.
 */
import type { DatasetColumn } from "@mixto/core";
import type { FormatEnvironment } from "@mixto/core/format";
import { iconButtonClass } from "@mixto/ui";
import { ListFilter, Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { StripLine, StripPart, stripChip } from "@/components/workbench/strip";
import { errorKey } from "@/lib/dataset-client";
import type { Look } from "@/lib/dataset-table/looking";
import { useAppFormat } from "@/lib/use-format";
import { ReadConfirmNotice } from "./estimate-notice";
import { RunFailureList } from "./run-info";
import { useLookText } from "./use-look-text";
import type { Looks } from "./use-looks";

/** Why they could not be looked for in the whole table, or what that asks first. */
export function LooksProblem({ looks }: { looks: Looks }) {
  const errors = useTranslations("datasets.errors");
  const table = useTranslations("datasets.table");
  const { failure } = looks;
  if (failure === null) return null;
  const { confirm, run } = failure;
  if (confirm !== undefined) {
    return (
      <ReadConfirmNotice
        ask={confirm}
        onCancel={looks.forgive}
        onConfirm={() => looks.seek({ bytesRead: confirm.estimatedBytesRead })}
      />
    );
  }
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-theme border border-danger px-3 py-2 text-body text-danger"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span>{errors(errorKey(failure))}</span>
        {run === undefined ? null : <RunFailureList run={run} />}
      </div>
      <button
        type="button"
        aria-label={table("dismiss")}
        title={table("dismiss")}
        className={iconButtonClass("ghost", "small")}
        onClick={looks.forgive}
      >
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}

const way =
  "inline-flex h-control shrink-0 items-center gap-1.5 rounded-theme px-2.5 text-support font-emphasis whitespace-nowrap motion-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:text-muted-foreground md:h-8";

export function LooksLine({
  looks,
  shown,
  environment,
  onKeep = null,
  keeping = false,
}: {
  looks: Looks;
  shown: readonly DatasetColumn[];
  environment: FormatEnvironment;
  /** Leaves only those in the table. `null`: here it is only to look. */
  onKeep?: (() => void) | null;
  keeping?: boolean;
}) {
  const t = useTranslations("datasets.table.looking");
  const format = useAppFormat();
  const text = useLookText(environment);
  const { chosen, looked, base, whole } = looks;
  const many = base?.rows.length ?? 0;
  const count = looked?.length ?? many;
  const strong = { strong: (children: React.ReactNode) => <strong>{children}</strong> };
  const written = { rows: count, written: format.number(count) };
  const counted = ({ truncated, matching }: NonNullable<Looks["base"]>) => {
    if (looked === null && whole) {
      if (!truncated) return t.rich("countWhole", { ...written, ...strong });
      if (typeof matching !== "number") return t.rich("firstWhole", { ...written, ...strong });
      const all = { rows: matching, written: format.number(matching) };
      return t.rich("countCut", { ...all, seen: format.number(many), ...strong });
    }
    const total = format.number(many);
    return t.rich(truncated ? "countFirst" : "count", { ...written, total, ...strong });
  };
  const named = (one: Look) => {
    const column = shown[one.at];
    return column === undefined
      ? { column: one.of.column, text: "" }
      : { column: column.label ?? column.name, text: text(one, column) };
  };
  return (
    <div className="flex h-full min-w-0 flex-1 items-center gap-x-1 max-md:flex-wrap">
      <StripLine fit>
        <StripPart name={t("looking")}>
          {chosen.map((one) => {
            const said = named(one);
            return (
              <button
                key={one.at}
                type="button"
                aria-label={t("drop", said)}
                title={t("drop", said)}
                className={`${stripChip} border-primary`}
                onClick={() => looks.choose(one.at, null)}
              >
                <span className="max-w-40 truncate text-muted-foreground">{said.column}</span>
                <span className="max-w-60 truncate font-emphasis">{said.text}</span>
                <X aria-hidden className="size-3.5 text-muted-foreground" />
              </button>
            );
          })}
        </StripPart>
      </StripLine>
      <div className="flex flex-1 shrink-0 items-center justify-between gap-x-4 pl-1 max-md:basis-full max-md:flex-wrap">
        <p role="status" className="numeric text-support whitespace-nowrap">
          {base === null ? null : counted(base)}
        </p>
        <div className="flex items-center gap-1 max-md:flex-wrap max-md:-mx-2.5">
          {looks.seeking ? (
            <button type="button" className={way} onClick={looks.stop}>
              {t("stop")}
            </button>
          ) : looks.canSeek ? (
            <button type="button" className={way} onClick={() => looks.seek()}>
              <Search aria-hidden className="size-4" />
              {t("seek")}
            </button>
          ) : null}
          {onKeep === null ? null : (
            <button
              type="button"
              disabled={keeping || looks.seeking || count === 0}
              className={way}
              onClick={onKeep}
            >
              <ListFilter aria-hidden className="size-4" />
              {t("keep")}
            </button>
          )}
          <button type="button" className={way} onClick={looks.clear}>
            {t("all")}
          </button>
        </div>
      </div>
    </div>
  );
}
