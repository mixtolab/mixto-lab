"use client";

import { deltaDirection, deltaTone, deltaToneWord } from "@mixto/ui";
import type { LeadFigure } from "@mixto/widgets-kit/lead-figures";
import { useTranslations } from "next-intl";

/** The change of a figure in one word: its sign says where it goes, its color if that is good. */
export function Change({ change }: { change: NonNullable<LeadFigure["change"]> }) {
  const t = useTranslations("widgets.shared");
  const direction = deltaDirection(change.change, null);
  const tone = deltaTone(direction, change.goodWhen);
  const word = change.pending ? null : deltaToneWord(tone);
  const color =
    change.pending || direction === "flat"
      ? "text-muted-foreground"
      : tone === "success"
        ? "text-trend-up"
        : tone === "danger"
          ? "text-trend-down"
          : "text-foreground";
  return (
    <span className={`numeric whitespace-nowrap font-emphasis ${color}`}>
      {change.points ? t("points", { value: change.text }) : change.text}
      {word === null ? null : <span className="sr-only">, {t(`tone.${word}`)}</span>}
    </span>
  );
}
