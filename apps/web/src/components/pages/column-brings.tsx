"use client";

/**
 * What a piece of data brings (ADR 0371): in a few words beside its name and, in its card, whole.
 * Where it was not read because it costs or because it does not fit, it is read from there.
 */
import type { FormattedColumn } from "@mixto/core/format";
import { useTranslations } from "next-intl";
import { ReadConfirmNotice } from "@/components/datasets/estimate-notice";
import { buttonSecondary } from "@/components/forms/classes";
import type { ColumnProfile } from "@/lib/column-profile/profile";
import type { KnownProfile } from "@/lib/column-profile/profiles";
import { type ColumnSaid, periodText, rangeText, sayColumn } from "@/lib/column-profile/say";
import { writerOf } from "@/lib/dataset-table/write-value";
import { useAppFormat } from "@/lib/use-format";
import type { DataBrings, PublishedFigures } from "./data-brings";

/** What is said of a column in the words of the screen. */
function useSaid() {
  const t = useTranslations("pages.data.brings");
  const format = useAppFormat();
  return (said: ColumnSaid | null): string | null => {
    if (said === null) return null;
    switch (said.kind) {
      case "period":
        return said.text;
      case "range":
        return t("range", { from: said.from, to: said.to });
      case "always":
        return t("always", { value: said.value });
      case "distinct":
        return t("distinct", { written: format.number(said.count), count: said.count });
      case "yes":
        return t("yes", { share: format.percent(said.share, 0) });
      default:
        return t(said.kind);
    }
  };
}

/** The few words that go beside the name of a column; `null` if nothing is known of it. */
export function useBeside({ environment }: DataBrings) {
  const say = useSaid();
  return (
    profile: ColumnProfile | null,
    column: FormattedColumn | undefined,
    measure: boolean,
  ): string | null =>
    profile === null
      ? null
      : say(sayColumn(profile, { ...(column ?? { type: profile.type }), measure }, environment));
}

/** What a column brings, whole, and when it was read. */
export function ColumnBrings({
  brings: { profiles, environment },
  datasetId,
  known,
  column,
}: {
  brings: DataBrings;
  datasetId: string;
  known: KnownProfile | undefined;
  column: FormattedColumn & { readonly name: string };
}) {
  const t = useTranslations("pages.data.brings");
  const format = useAppFormat();
  if (known === undefined) return null;
  const { state, profile } = known;
  const own = profile?.columns.find((one) => one.name === column.name);
  const write = writerOf(column, environment);
  if (state.kind === "confirm") {
    return (
      <ReadConfirmNotice
        ask={state.ask}
        onCancel={() => profiles.forget(datasetId)}
        onConfirm={() => profiles.readNow(datasetId, { bytesRead: state.ask.estimatedBytesRead })}
      />
    );
  }
  const read = (label: "read" | "again" | "retry") => (
    <button
      type="button"
      className="font-emphasis text-foreground underline-offset-4 hover:underline"
      onClick={() => profiles.readNow(datasetId)}
    >
      {t(label)}
    </button>
  );
  if (profile === null) {
    if (state.kind === "loading" || state.kind === "ready") {
      return <p role="status">{t("reading")}</p>;
    }
    return (
      <div className="flex flex-col items-start gap-1.5">
        <p>{t(state.kind)}</p>
        {state.kind === "failed" ? (
          read("retry")
        ) : (
          <button
            type="button"
            className={buttonSecondary}
            onClick={() => profiles.readNow(datasetId)}
          >
            {t("read")}
          </button>
        )}
      </div>
    );
  }
  const lines: string[] = [];
  if (own !== undefined) {
    const { range, distinct, filled, type } = own;
    if (range !== undefined && distinct > 1) {
      const dated = type === "date" || type === "datetime";
      const text = dated ? periodText(range.from, range.to, environment) : null;
      lines.push(text ?? t("range", rangeText(range, column, environment, false)));
    }
    if (filled > 0 && type !== "boolean") {
      lines.push(
        distinct === filled && filled > 1
          ? t("allDistinct")
          : t("distinct", { written: format.number(distinct), count: distinct }),
      );
    }
    if (filled === 0) lines.push(t("empty"));
    else if (filled < profile.rows) {
      lines.push(t("without", { share: format.percent(1 - filled / profile.rows, 0) }));
    }
  }
  // With every name different, the first ones are none in particular.
  const top = own?.top !== undefined && (own.top[0]?.count ?? 0) > 1 ? own.top : [];
  return (
    <div className="flex flex-col gap-2 border-t pt-2">
      {lines.length === 0 ? null : <p className="numeric text-foreground">{lines.join(" · ")}</p>}
      {top.length === 0 || own === undefined ? null : (
        <ul className="numeric text-support text-foreground">
          {top.map(({ value, count }) => (
            <li key={String(value)} className="flex h-6 items-center justify-between gap-3">
              <span className="min-w-0 truncate">
                {typeof value === "boolean" ? t(value ? "true" : "false") : write(value)}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {format.percent(count / own.filled, 0)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="flex flex-wrap justify-between gap-x-3">
        <span role="status">
          {state.kind === "loading"
            ? t("reading")
            : state.kind === "failed"
              ? t("failed")
              : t("readAt", { when: format.relative(profile.readAt, new Date()) })}
        </span>
        {state.kind === "loading" ? null : read(state.kind === "failed" ? "retry" : "again")}
      </p>
    </div>
  );
}

/** The figure of a measure or, if it was not read because it costs, the way to read it. */
export function MeasureBrings({ name, figures }: { name: string; figures: PublishedFigures }) {
  const t = useTranslations("pages.data.brings");
  const figure = figures.measures.get(name);
  if (figure !== undefined) {
    return <p className="numeric text-title font-strong text-foreground">{figure}</p>;
  }
  const waiting = figures.waiting.find(({ asked }) => asked.question.measures.includes(name));
  const { desk } = figures;
  if (waiting === undefined || desk === null) {
    return figures.failed.has(name) ? <p>{t("noFigure")}</p> : null;
  }
  const { asked, reading } = waiting;
  if (reading.kind === "confirm") {
    return (
      <ReadConfirmNotice
        ask={reading.ask}
        onCancel={() => desk.readings.forget(asked)}
        onConfirm={() =>
          desk.readings.readNow(asked, { bytesRead: reading.ask.estimatedBytesRead })
        }
      />
    );
  }
  return (
    <div className="flex flex-col items-start gap-1.5">
      <p>{t("unkept")}</p>
      <button
        type="button"
        className={buttonSecondary}
        onClick={() => desk.readings.readNow(asked)}
      >
        {t("read")}
      </button>
    </div>
  );
}
