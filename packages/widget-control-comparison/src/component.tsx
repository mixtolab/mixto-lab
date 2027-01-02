import { Switch } from "@mixto/ui";
import type { WidgetPeriod, WidgetViewProps } from "@mixto/widgets";
import { ChoiceGroup, type ChoiceItem } from "@mixto/widgets-kit/choice-group";
import { boundVariable, CHANGE_EVENT, sameValue, writesType } from "@mixto/widgets-kit/control";
import { comparisonText } from "@mixto/widgets-kit/control-text";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { COMPARISONS, comparisonValue, OFFERS, readOptions, type SwitchTarget } from "./options";

const CURRENT = "current";

/**
 * What the switch says it does. The year is the one before the period in sight, never a fixed
 * one; with no period, or one that spans two years, no year is named.
 */
function switchLabel(
  target: Exclude<SwitchTarget, "shift">,
  period: WidgetPeriod | null | undefined,
  t: ReturnType<typeof useTranslations<"widgets.controls">>,
): string {
  if (target === "previous_period") return t("comparison.withPreviousPeriod");
  const year = period?.from.slice(0, 4);
  if (year === undefined || year !== period?.to.slice(0, 4)) {
    return t("comparison.withPreviousYear");
  }
  return t("comparison.withYear", { year: String(Number(year) - 1) });
}

/**
 * The comparison toggle: a row of options or a switch. If the variable brings a comparison that is not among
 * those offered (a shift or a workspace rule, from the document or the address), it is shown too, chosen, so
 * that the person sees what is being compared.
 */
export default function ControlComparison({
  options,
  interactions,
  period,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, ["comparison"])) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  if (chosen.look === "switch") {
    const target = comparisonValue(chosen.switchTo, chosen);
    const on = variable.value !== null;
    // A comparison the switch does not offer (from the address or the page) is still named.
    const label =
      on && !sameValue(variable.value, target)
        ? comparisonText(variable.value, t)
        : chosen.switchTo === "shift"
          ? t("comparison.withShift", { shift: comparisonText(target, t) })
          : switchLabel(chosen.switchTo, period, t);
    return (
      <Switch
        label={label}
        checked={on}
        onChange={(event) =>
          interactions?.emit(CHANGE_EVENT, { value: event.target.checked ? target : null })
        }
      />
    );
  }
  const offered = COMPARISONS.filter((c) => chosen[OFFERS[c]]);
  const items: ChoiceItem[] = offered.map((c) => ({
    key: c,
    label: comparisonText(comparisonValue(c, chosen), t),
    checked: sameValue(variable.value, comparisonValue(c, chosen)),
  }));
  if (!items.some((item) => item.checked)) {
    items.push({ key: CURRENT, label: comparisonText(variable.value, t), checked: true });
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ChoiceGroup
        legend={variable.label}
        showLegend={chosen.showLabel}
        multiple={false}
        look="segments"
        items={items}
        onPick={(key) => {
          const choice = COMPARISONS.find((c) => c === key);
          if (choice) interactions?.emit(CHANGE_EVENT, { value: comparisonValue(choice, chosen) });
        }}
      />
    </div>
  );
}
