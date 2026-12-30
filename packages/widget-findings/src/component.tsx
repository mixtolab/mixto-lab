import { calendarWriter } from "@mixto/core/format";
import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellAside } from "@mixto/widgets-kit/cell-head";
import { stepName } from "@mixto/widgets-kit/goal";
import { LookTile } from "@mixto/widgets-kit/look";
import { writers as makeWriters, slotIndex, type Writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { type Fact, factsOf, lastStep, summaryOf } from "./facts";
import { type FindingsOptions, readOptions } from "./options";

const strong = (chunks: ReactNode) => (
  <strong className="font-emphasis text-foreground">{chunks}</strong>
);

/**
 * What is worth saying, in words (ADR 0307): a line for each thing that did something out of the
 * ordinary the last time, or one sentence with who is short of its goal and how the others are. Every
 * figure comes from the data and every text from the language keys.
 */
export default function Findings({ data, format, options, locale }: WidgetViewProps<ReactNode>) {
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  return chosen.look === "sentence" ? (
    <Sentence main={data.main} write={write} chosen={chosen} />
  ) : (
    <List main={data.main} write={write} chosen={chosen} locale={locale} />
  );
}

/** Nothing has a value and a goal: it is said, a blank card would look broken. */
function Nothing() {
  const t = useTranslations("widgets.findings");
  return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
}

interface PartProps {
  main: WidgetResult;
  write: Writers;
  chosen: FindingsOptions;
}

function Sentence({ main, write, chosen }: PartProps) {
  const t = useTranslations("widgets.findings.sentence");
  const summary = useMemo(() => summaryOf(main), [main]);
  if (summary === null) return <Nothing />;
  const nameOf = write.of(main.columns[slotIndex(main, "member")]);
  const amount = write.value(main.columns[slotIndex(main, "value")], {
    format: "auto",
    decimals: null,
    abbreviate: chosen.abbreviate,
  });
  const { worst, rest, count } = summary;
  const others = { amount: amount(Math.abs(rest.gap)), count: rest.count };
  return (
    <p data-enter="column" className="numeric m-0 text-body text-muted-foreground">
      {worst === null
        ? t.rich("all", { amount: others.amount, count, b: strong })
        : t.rich("short", {
            name: nameOf(worst.member),
            amount: amount(Math.abs(worst.gap)),
            b: strong,
          })}
      {worst === null || rest.count === 0 ? null : (
        <> {t.rich(rest.gap < 0 ? "othersShort" : "othersOver", { ...others, b: strong })}</>
      )}
    </p>
  );
}

function List({ main, write, chosen, locale }: PartProps & { locale: string }) {
  const t = useTranslations("widgets.findings");
  const facts = useMemo(() => factsOf(main, chosen.limit), [main, chosen.limit]);
  const dates = useMemo(() => lastStep(main), [main]);
  if (facts.length === 0) return <Nothing />;
  const nameOf = write.of(main.columns[slotIndex(main, "member")]);
  const step = stepName(dates);
  const last = dates.reduce<unknown>(
    (latest, date) =>
      latest === null || Date.parse(String(date)) > Date.parse(String(latest)) ? date : latest,
    null,
  );
  const calendar = calendarWriter(locale);
  const say = (fact: Fact) =>
    t.rich(`facts.${fact.kind}`, {
      name: nameOf(fact.member),
      times: fact.times,
      total: fact.of,
      step,
      others: write.list(fact.also.map(nameOf)),
      more: fact.also.length,
      b: strong,
    });
  return (
    <>
      {last === null ? null : (
        <CellAside>
          <span className="numeric text-caption text-muted-foreground">
            {step === "week"
              ? calendar.range(String(last), weekEnd(String(last)), false)
              : calendar.date(String(last))}
          </span>
        </CellAside>
      )}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {facts.map((fact) => (
          <li
            key={String(fact.member)}
            data-enter="row"
            data-fact={fact.kind}
            className="flex min-w-0 items-start gap-2.5"
          >
            <LookTile
              names={chosen.names}
              value={fact.member}
              name={nameOf(fact.member)}
              size="small"
            />
            <p className="m-0 min-w-0 flex-1 break-words pt-0.5 text-support text-muted-foreground">
              {say(fact)}
            </p>
            <span className="numeric shrink-0 pt-0.5 text-support text-muted-foreground">
              {write.progress(fact.share).text}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A week is named by its first day: the last one is six days later. */
function weekEnd(first: string): string {
  const day = new Date(Date.parse(first));
  day.setUTCDate(day.getUTCDate() + 6);
  return day.toISOString().slice(0, 10);
}
