/** What is told first, in words: whose it is, what happened, its figure and since when (ADR 0411). */
import { countUp } from "@mixto/widgets-kit/entrance";
import { FIGURE_OF_PIECE, Figure } from "@mixto/widgets-kit/figure";
import { FIGURE_TONES, type FigureTone } from "@mixto/widgets-kit/plot-columns";
import { useMemo } from "react";
import type { News } from "./news";
import type { FindingsOptions } from "./options";
import type { Row } from "./rows";
import type { Sayer } from "./say";
import { Sign } from "./sign";

/** Besides the one that is told, how many more of the same one are offered. */
const MORE = 2;

/** A change reads in its color if somebody said which way is good, and as any figure if not. */
export const toneClass = (tone: FigureTone): string =>
  FIGURE_TONES[tone === "quiet" ? "plain" : tone];

export function Front({
  row: { one, news },
  told,
  few,
  say,
  chosen,
  onTell,
}: {
  row: Row;
  /** Which of its news is the one that is told; `null`, nothing happened to it. */
  told: News | null;
  /** So few times that nobody knows what is usual. */
  few: boolean;
  say: Sayer;
  chosen: FindingsOptions;
  onTell: (news: News) => void;
}) {
  const { t } = say;
  const last = one.values.length - 1;
  const [value, goal] = [one.values[last] ?? null, one.goals[last] ?? null];
  const change = one.changes[last] ?? null;
  const said = say.fullChange(one, last);
  const count = useMemo(
    () => (value === null ? undefined : countUp(one.raw[last], say.raw)),
    [one, last, value, say],
  );
  const what = told
    ? say.tells(told)
    : few
      ? t("few", { count: last + 1, span: say.span(last + 1) })
      : t("calm");
  return (
    <div data-findings-front="" data-enter="column" className="min-w-0 px-card pt-0.5 pb-2.5">
      <p className="m-0 line-clamp-3 break-words text-body text-muted-foreground">
        {say.name(one)}
      </p>
      <p className="m-0 text-balance text-display-small font-strong">{what}</p>
      {chosen.showFigure && value !== null ? (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
          <Figure text={say.valueOf(one, last)} size={FIGURE_OF_PIECE} count={count} />
          {change === null || said === null ? null : (
            <span className="numeric text-support text-muted-foreground">
              {change === 0 ? (
                t("same", { versus: say.versus(one, last), than: say.than(one, last) })
              ) : (
                <>
                  <span className={toneClass(say.tone(change))}>{said}</span>{" "}
                  {say.versus(one, last)}
                </>
              )}
            </span>
          )}
        </div>
      ) : null}
      {goal === null || value === null ? null : (
        <p className="numeric m-0 text-support text-muted-foreground">
          {t("goalOf", { value: say.goalOf(one, last) })}{" "}
          <span className="text-foreground">{say.gap(value - goal)}</span>
        </p>
      )}
      {news
        .filter((other) => other !== told)
        .slice(0, MORE)
        .map((other) => (
          <button
            key={other.kind}
            type="button"
            onClick={() => onTell(other)}
            className="-ml-1.5 mt-0.5 flex w-fit max-w-full cursor-pointer items-start gap-1.5 rounded-theme-small border-0 bg-transparent px-1.5 py-0.5 text-left text-support text-foreground hover:bg-muted"
          >
            <span className="flex h-(--mx-text-support-line) items-center">
              <Sign kind={other.kind} />
            </span>
            <span className="min-w-0 break-words">{say.tells(other)}</span>
          </button>
        ))}
    </div>
  );
}
