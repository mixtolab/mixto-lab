/**
 * What a widget says of its comparison (ADR 0264): against which dates it is, whether the current
 * period is not over yet, or why it could not be done. A period in progress is compared with the
 * other one whole (ADR 0162), or up to the same day if the page asks for it (ADR 0312): without
 * saying it, an even sales figure would be read as a drop.
 *
 * The texts arrive in the person's language, and dates are written like the workspace's. Comparing
 * against another measure has no periods: there is nothing to say.
 */
import type { ComparisonFailure, WidgetResult } from "@mixto/widgets";
import type { Writers } from "./numbers";

export interface ComparisonNoteProps {
  readonly result: WidgetResult;
  readonly write: Writers;
  /** The common texts of the widgets (`widgets.shared`). */
  readonly t: (
    key:
      | "compareFailed"
      | `compareFailures.${ComparisonFailure}`
      | "comparedPeriod"
      | "comparedInProgress"
      | "comparedSamePoint",
    values?: { readonly from: string; readonly to: string },
  ) => string;
  readonly className?: string | undefined;
  /**
   * Whoever builds the page may not say the dates. That it could not be compared is always said.
   */
  readonly showPeriods?: boolean | undefined;
}

/** Why it could not be compared; without a known cause, the general text. */
export function notCompared(
  { comparison }: WidgetResult,
  t: (key: "compareFailed" | `compareFailures.${ComparisonFailure}`) => string,
): string {
  const cause = comparison && "failed" in comparison ? comparison.cause : undefined;
  return t(cause === undefined ? "compareFailed" : `compareFailures.${cause}`);
}

export function ComparisonNote({
  result,
  write,
  t,
  className = "",
  showPeriods = true,
}: ComparisonNoteProps) {
  const comparison = result.comparison;
  if (comparison === undefined) return null;
  let text: string;
  if ("failed" in comparison) text = notCompared(result, t);
  else {
    if (!showPeriods) return null;
    const range = comparison.periods?.comparison;
    if (range === undefined || range === null) return null;
    const writeDay = write.of({ name: "from", type: "date", role: null });
    let key: "comparedSamePoint" | "comparedInProgress" | "comparedPeriod" = "comparedPeriod";
    if (comparison.periods?.samePoint === true) key = "comparedSamePoint";
    else if (comparison.periods?.inProgress === true) key = "comparedInProgress";
    text = t(key, {
      from: writeDay(range.from),
      to: writeDay(range.to),
    });
  }
  return <p className={`m-0 text-caption text-muted-foreground ${className}`}>{text}</p>;
}
