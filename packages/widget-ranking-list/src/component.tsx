import type { WidgetColumn, WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { Bar, barShare, maxAbsOf } from "@mixto/widgets-kit/bar";
import { Delta } from "@mixto/widgets-kit/delta";
import { writers as makeWriters, slotIndex, toNumber } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { readOptions } from "./options";

/** Con qué forma se escribe el lugar de un renglón y la cuenta de los que no se muestran: un entero. */
const COUNT: WidgetColumn = { name: "", type: "integer", role: null };

/**
 * La lista de ranking (ADR 0191). Cada fila del resultado es un renglón, en el orden en que
 * llega: el lugar, el nombre (que se parte en renglones, nunca se corta), el valor y, debajo, la
 * barra contra el mayor de los que se muestran y la variación frente a su comparación. Se
 * muestran los primeros `limit`; si llegan más, la lista dice cuántos quedan fuera. La fila del
 * «resto» no compite: va al final, sin lugar ni barra. Los estados los dibuja el visor; todo
 * texto sale de las claves de idioma, todo número de la función de formato y todo color del tema.
 */
export default function RankingList({ data, format, options }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.rankingList");
  const shared = useTranslations("widgets.shared");
  const chosen = useMemo(() => readOptions(options), [options]);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  const main = data.main;
  const labelAt = slotIndex(main, "label");
  const valueAt = slotIndex(main, "value");
  if (labelAt < 0 || valueAt < 0) {
    return <p className="m-0 text-body text-muted-foreground">{t("empty")}</p>;
  }
  const againstAt = chosen.showChange ? slotIndex(main, "against") : -1;
  const valueColumn = main.columns[valueAt];
  const name = write.of(main.columns[labelAt]);
  const value = write.value(valueColumn, chosen);
  const count = write.of(COUNT);

  const ranked = main.rows.map((row, at) => ({ row, at })).filter(({ at }) => at !== main.restRow);
  const shown = ranked.slice(0, chosen.limit);
  const rest = main.restRow === null ? undefined : main.rows[main.restRow];
  const left = ranked.length - shown.length;
  const maxAbs = maxAbsOf(shown.map(({ row }) => row[valueAt]));
  const total = totalOf(main, valueAt);
  const share = (row: readonly unknown[]) => {
    const part = toNumber(row[valueAt]);
    if (!chosen.showShare || total === null || part === null) return null;
    return (
      <span className="numeric w-14 shrink-0 text-right text-caption text-muted-foreground">
        {write.share(part / total)}
      </span>
    );
  };
  const labels = {
    up: shared("delta.up"),
    down: shared("delta.down"),
    flat: shared("delta.flat"),
    missing: shared("delta.missing"),
  };
  const tones = { good: shared("tone.good"), bad: shared("tone.bad") };

  const change = (row: readonly unknown[]) => {
    if (againstAt < 0) return null;
    const delta = write.change(
      valueColumn,
      chosen,
      row[valueAt],
      row[againstAt],
      main.columns[againstAt],
    );
    return (
      <Delta
        change={delta.change}
        text={delta.points ? shared("points", { value: delta.text }) : delta.text}
        goodWhen={chosen.goodWhen}
        labels={labels}
        tones={tones}
        note={null}
      />
    );
  };

  const line = "flex min-w-0 items-baseline gap-3";
  const figure = "numeric ml-auto shrink-0 text-body font-emphasis";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <ol aria-label={t("label")} className="m-0 flex min-w-0 list-none flex-col p-0">
        {shown.map(({ row, at }, place) => (
          <li key={at} className="flex min-w-0 gap-3 py-2">
            {chosen.showPosition ? (
              <span className="numeric w-6 shrink-0 text-right text-body text-muted-foreground">
                {count(place + 1)}
              </span>
            ) : null}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className={line}>
                <span className="min-w-0 break-words text-body">{name(row[labelAt])}</span>
                <span className={figure}>{value(row[valueAt])}</span>
                {share(row)}
              </div>
              {chosen.showBar ? (
                <Bar
                  share={barShare(row[valueAt], maxAbs)}
                  accent={chosen.accent}
                  className="h-1 w-full"
                />
              ) : null}
              {change(row)}
            </div>
          </li>
        ))}
      </ol>
      {rest ? (
        <div data-rest="" className={`${line} text-muted-foreground`}>
          <span className="min-w-0 break-words text-body">{name(rest[labelAt])}</span>
          <span className={figure}>{value(rest[valueAt])}</span>
          {share(rest)}
        </div>
      ) : null}
      {left > 0 ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t("more", { count: left, text: count(left) })}
        </p>
      ) : null}
      {chosen.showTotal && total !== null ? (
        <div data-total="" className={`${line} border-t-(length:--mx-border-thin) pt-2`}>
          <span className="text-body text-muted-foreground">{t("total")}</span>
          <span className={figure}>{value(total)}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * What the values add up to, or `null` if adding them would not say anything true: only sums and
 * counts add up, only with every row in hand, and a share needs parts that are not negative.
 */
function totalOf(main: WidgetResult, valueAt: number): number | null {
  const agg = main.columns[valueAt]?.agg;
  if ((agg !== "sum" && agg !== "count") || main.truncated) return null;
  let total = 0;
  for (const row of main.rows) {
    const part = toNumber(row[valueAt]);
    if (part === null || part < 0) return null;
    total += part;
  }
  return total > 0 ? total : null;
}
