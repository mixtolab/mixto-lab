import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { CellAside } from "@mixto/widgets-kit/cell-head";
import { goalComparable, stepName } from "@mixto/widgets-kit/goal";
import { LookTile } from "@mixto/widgets-kit/look";
import {
  writers as makeWriters,
  oneForm,
  slotIndex,
  type Writers,
} from "@mixto/widgets-kit/numbers";
import { partKey } from "@mixto/widgets-kit/parts";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { type Fact, factsOf, lastStep, summaryOf } from "./facts";
import { type FindingsOptions, readOptions } from "./options";

const strong = (chunks: ReactNode) => (
  <strong className="font-emphasis text-foreground">{chunks}</strong>
);

/**
 * What is worth saying, in words (ADR 0311): a line for each thing that did something out of the
 * ordinary the last time, or one sentence with who is short of its goal and how the others are. Every
 * figure comes from the data and every text from the language keys.
 */
export default function Findings({ data, format, options }: WidgetViewProps<ReactNode>) {
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  if (!goalComparable(data.main, write.comparable)) return <NotComparable />;
  return chosen.look === "sentence" ? (
    <Sentence main={data.main} write={write} chosen={chosen} />
  ) : (
    <List main={data.main} write={write} chosen={chosen} />
  );
}

/** Nothing has a value and a goal: it is said, a blank card would look broken. */
function Nothing() {
  const t = useTranslations("widgets.findings");
  return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
}

/** A value and a goal in different things: no figure, and why. */
function NotComparable() {
  const t = useTranslations("widgets.shared");
  return <p className="m-0 text-body text-muted-foreground">{t("goalNotComparable")}</p>;
}

/** The name of a member as it is read: an empty one says so, apart from a missing one. */
function useNames(main: WidgetResult, write: Writers): (value: unknown) => string {
  const t = useTranslations("widgets.shared");
  const name = write.of(main.columns[slotIndex(main, "member")]);
  return (value) => (value === "" ? t("emptyText") : name(value));
}

interface PartProps {
  main: WidgetResult;
  write: Writers;
  chosen: FindingsOptions;
}

function Sentence({ main, write, chosen }: PartProps) {
  const t = useTranslations("widgets.findings.sentence");
  const whole = useTranslations("widgets.findings");
  const summary = useMemo(() => summaryOf(main, write.comparable), [main, write]);
  const nameOf = useNames(main, write);
  if (summary === null) return <Nothing />;
  if (summary === "not_additive") {
    return <p className="m-0 text-body text-muted-foreground">{whole("cannotAdd")}</p>;
  }
  const { worst, rest, count } = summary;
  const form = { format: "auto", decimals: null, abbreviate: chosen.abbreviate } as const;
  const amount = write.value(
    main.columns[slotIndex(main, "value")],
    oneForm(form, [worst?.gap, rest.gap]),
  );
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

function List({ main, write, chosen }: PartProps) {
  const t = useTranslations("widgets.findings");
  const facts = useMemo(
    () => factsOf(main, chosen.limit, write.comparable),
    [main, chosen.limit, write],
  );
  const dates = useMemo(() => lastStep(main), [main]);
  const nameOf = useNames(main, write);
  if (facts.length === 0) return <Nothing />;
  const step = stepName(dates);
  const last = dates.reduce<unknown>(
    (latest, date) =>
      latest === null || Date.parse(String(date)) > Date.parse(String(latest)) ? date : latest,
    null,
  );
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
              ? write.range(String(last), weekEnd(String(last)))
              : write.of(main.columns[slotIndex(main, "axis")])(last)}
          </span>
        </CellAside>
      )}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {facts.map((fact) => (
          <li
            key={partKey(fact.member)}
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
