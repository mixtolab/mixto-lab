/** All of it in a sentence or two: how it ended up, and what is most worth looking at (ADR 0411). */
import type { WidgetResult } from "@mixto/widgets";
import { oneForm, slotIndex, type Writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { toneClass } from "./front";
import { summaryOf } from "./goals";
import type { FindingsOptions } from "./options";
import type { Edition, Reading } from "./read";
import { inSentence, type Sayer } from "./say";

const strong = (chunks: ReactNode) => (
  <strong className="font-emphasis text-foreground">{chunks}</strong>
);
const SENTENCE = "numeric m-0 text-body text-muted-foreground";

export const Note = ({ children }: { children: ReactNode }) => (
  <p className="m-0 text-body text-muted-foreground">{children}</p>
);

/** Who is the furthest from its goal, and how the others are. */
export function GoalSentence({
  main,
  write,
  chosen,
  nameOf,
}: {
  main: WidgetResult;
  write: Writers;
  chosen: FindingsOptions;
  nameOf: (value: unknown) => string;
}) {
  const t = useTranslations("widgets.findings.sentence");
  const whole = useTranslations("widgets.findings");
  const summary = summaryOf(main, write.comparable);
  if (summary === null) return <Note>{whole("empty")}</Note>;
  if (summary === "not_additive") return <Note>{whole("cannotAdd")}</Note>;
  const { worst, rest, count } = summary;
  const { format, decimals, abbreviate } = chosen;
  const amount = write.value(
    main.columns[slotIndex(main, "value")],
    oneForm({ format, decimals, abbreviate }, [worst?.gap, rest.gap]),
  );
  const others = { amount: amount(Math.abs(rest.gap)), count: rest.count };
  return (
    <p data-enter="column" className={SENTENCE}>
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

/** What happened the last time: the total, and then what happens the least. */
export function NewsSentence({
  reading,
  edition: { told },
  say,
}: {
  reading: Reading;
  edition: Edition;
  say: Sayer;
}) {
  const t = useTranslations("widgets.findings.brief");
  const { total, series, times } = reading;
  const last = times.moments.length - 1;
  const moment = times.moments[last];
  if (!moment) return null;
  const on = say.on(moment);
  const parts: ReactNode[] = [];
  const lower = (text: string) => inSentence(text, say.locale);
  const alone = series.length === 1 ? series[0] : undefined;
  const all = total?.series ?? alone;
  const ofAll = all ? told.find(({ one }) => one === all)?.news[0] : undefined;
  const change = all?.changes[last] ?? null;
  if (all && all.values[last] != null) {
    const kind =
      total && total.kind !== "total" ? ` ${say.t("summary", { kind: total.kind })}` : "";
    parts.push(
      t.rich("total", {
        figure: say.valueOf(all, last),
        what: `${lower(say.measure)}${kind}`,
        on,
        change:
          change === null || say.fullChange(all, last) === null
            ? "none"
            : change === 0
              ? "same"
              : "other",
        moved: say.t("moved", {
          way: (change ?? 0) > 0 ? "up" : "down",
          amount: (say.change(all, last) ?? "").replace(/^[+\-−]\s?/, ""),
        }),
        than: say.than(all, last),
        told: ofAll ? "yes" : "none",
        tells: ofAll ? lower(say.tells(ofAll)) : "",
        b: strong,
        c: (chunks) => <span className={toneClass(say.tone(change))}>{chunks}</span>,
      }),
    );
  }
  const others = told.filter(({ one }) => one !== all);
  const [first, second] = others;
  if (first) {
    const { one, news } = first;
    parts.push(
      t.rich("one", {
        name: say.name(one),
        on,
        // The first sentence already said when.
        dated: parts.length > 0 ? "no" : "yes",
        tells: lower(say.tells(news[0])),
        known: one.values[last] == null ? "no" : "yes",
        figure: say.valueOf(one, last),
        b: strong,
      }),
    );
    if (second) {
      parts.push(
        t.rich("others", {
          count: others.length - 1,
          other: say.name(second.one),
          b: strong,
        }),
      );
    }
  } else if (change && total) {
    const way = Math.sign(change);
    const moved = series
      .filter(({ changes }) => Math.sign(changes[last] ?? 0) === way)
      .sort((a, b) => Math.abs(b.changes[last] ?? 0) - Math.abs(a.changes[last] ?? 0));
    const [most] = moved;
    if (most) {
      parts.push(
        t.rich("mover", {
          way: way > 0 ? "up" : "down",
          name: say.name(most),
          amount: say.gap(most.changes[last] ?? 0),
          b: strong,
        }),
      );
    }
  }
  if (reading.untold === "part" || (reading.untold && parts.length === 0)) {
    parts.push(`${say.untold}.`);
  } else if (parts.length === 0) parts.push(t("calm", { on }));
  return (
    <p data-enter="column" className={SENTENCE}>
      {parts.map((part, at) => (
        // Each sentence is always in its place.
        // biome-ignore lint/suspicious/noArrayIndexKey: see above
        <span key={at}>
          {at > 0 ? " " : null}
          {part}
        </span>
      ))}
    </p>
  );
}
