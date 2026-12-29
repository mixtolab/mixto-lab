"use client";

import { useTranslations } from "next-intl";
import type { RunResponseDto } from "@/lib/dataset-api";
import type { RunFailureDetails } from "@/lib/dataset-client";
import { useAppFormat } from "@/lib/use-format";
import { HelpCode } from "../connections/source-help";

/**
 * The notice that the result is from before (ADR 0111): what was saved expired, it was delivered
 * because the dataset asked to "serve and refresh", and it is being recalculated. It says since
 * when it expired and what happened with the refresh. Without this, whoever sees the table would
 * believe they are today's data.
 */
export function StaleNotice({ last }: { last: RunResponseDto | null }) {
  const t = useTranslations("datasets.cache.staleNotice");
  const format = useAppFormat();
  if (last?.stale !== true) return null;
  const expired = last.expiresAt ? new Date(last.expiresAt) : null;
  return (
    <section
      role="status"
      data-testid="stale-notice"
      aria-label={t("title")}
      className="mb-3 flex flex-col gap-1 break-words rounded-theme border border-warning px-3 py-2 text-body"
    >
      <p className="font-emphasis text-warning">{t("title")}</p>
      {expired ? <p>{t("expired", { when: format.relative(expired, new Date()) })}</p> : null}
      <p>{t(last.refresh ?? "unavailable")}</p>
    </section>
  );
}

/** What happened with the last run: where the data came from and how long it took. */
export function CacheInfo({ last }: { last: RunResponseDto | null }) {
  const t = useTranslations("datasets.cache");
  const format = useAppFormat();
  if (!last) return <p className="text-body text-muted-foreground">{t("none")}</p>;
  return (
    <dl className="grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-body">
      <dt className="text-muted-foreground">{t("origin")}</dt>
      <dd>{t(`origins.${last.origin}`)}</dd>
      <dt className="text-muted-foreground">{t("age")}</dt>
      <dd>{last.ageSeconds === null ? t("fresh") : format.duration(last.ageSeconds, "seconds")}</dd>
      {last.stale === true ? (
        <>
          <dt className="text-muted-foreground">{t("staleState")}</dt>
          <dd>
            {last.expiresAt ? format.dateTime(new Date(last.expiresAt), "short", "short") : ""}
          </dd>
        </>
      ) : null}
      {last.origin === "cache" && last.stale !== true ? (
        <>
          <dt className="text-muted-foreground">{t("expires")}</dt>
          <dd>
            {last.expiresAt
              ? format.dateTime(new Date(last.expiresAt), "short", "short")
              : t("noExpiry")}
          </dd>
        </>
      ) : null}
      {last.saved ? (
        <>
          <dt className="text-muted-foreground">{t("savedCopy")}</dt>
          <dd>
            {format.dateTime(new Date(last.saved.readAt), "medium", "short")}
            {last.saved.late ? ` (${t("savedLate")})` : ""}
          </dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">{t("duration")}</dt>
      <dd>{format.duration(last.durationMs, "milliseconds")}</dd>
      <dt className="text-muted-foreground">{t("rows")}</dt>
      <dd>
        {last.rows.length}
        {last.truncated ? ` (${t("truncated")})` : ""}
      </dd>
    </dl>
  );
}

/** How many detail lines of a rejection are shown; the rest is counted. */
const MAX_DETAIL_LINES = 8;

/**
 * What the engine told of a rejection: where each problem of the text is, which parameter fails,
 * what the read-only filter found, the cap that was passed, the source message and, if the source
 * did not understand the query, with what type each parameter travelled and what to declare. There
 * are never parameter values: the engine does not send them.
 */
export function RunFailureList({ run }: { run: RunFailureDetails }) {
  const t = useTranslations("datasets.problems");
  const format = useAppFormat();
  const lines = [
    ...run.template.map((p) =>
      t("atPosition", {
        line: p.line,
        column: p.column,
        problem: t(`template.${p.problem}`),
      }),
    ),
    ...run.parameters.map((p) =>
      t("forParameter", { parameter: p.parameter, problem: t(`parameters.${p.problem}`) }),
    ),
    ...run.readOnly.map((p) =>
      p.word === null
        ? t(`readOnly.${p.problem}`)
        : t("withWord", { problem: t(`readOnly.${p.problem}`), word: p.word }),
    ),
  ];
  if (run.limit?.kind === "time") {
    lines.push(t("maxSeconds", { seconds: Math.max(1, Math.round(run.limit.max / 1000)) }));
  }
  if (run.limit?.kind === "bytes_read") {
    lines.push(t("maxMegabytes", { size: format.bytes(run.limit.max) }));
  }
  if (run.sourceMessage !== null) lines.push(t("sourceMessage", { message: run.sourceMessage }));
  // The source did not understand the query and there are parameters that travel with their type:
  // what to declare.
  if (run.typedParameters.length > 0) {
    const names = run.typedParameters.map((p) =>
      t("typedParameter", { parameter: p.parameter, type: t(`typed.${p.type}`) }),
    );
    lines.push(t("typedHint", { parameters: names.join("; ") }));
  }
  if (lines.length === 0 && !run.help) return null;
  const shown = lines.slice(0, MAX_DETAIL_LINES);
  const more = lines.length - shown.length;
  return (
    <ul aria-label={t("title")} className="flex list-disc flex-col gap-1 pl-5 text-body">
      {shown.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two lines may say the same and they do not change place.
        <li key={index} className="break-words">
          {line}
        </li>
      ))}
      {more > 0 ? <li>{t("more", { count: more })}</li> : null}
      {run.help ? (
        <li className="list-none">
          <HelpCode help={run.help} />
        </li>
      ) : null}
    </ul>
  );
}
