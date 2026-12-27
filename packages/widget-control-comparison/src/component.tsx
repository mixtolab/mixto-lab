import type { WidgetViewProps } from "@mixto/widgets";
import { ChoiceGroup, type ChoiceItem } from "@mixto/widgets-kit/choice-group";
import { boundVariable, CHANGE_EVENT, sameValue, writesType } from "@mixto/widgets-kit/control";
import { comparisonText } from "@mixto/widgets-kit/control-text";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { COMPARISONS, comparisonValue, readOptions } from "./options";

const CURRENT = "current";

/**
 * El alternador de comparación: una fila de opciones. Si la variable trae una comparación que no
 * es de las ofrecidas (un corrimiento o una regla del espacio, desde el documento o la dirección),
 * se muestra también, elegida, para que la persona vea qué se está comparando.
 */
export default function ControlComparison({ options, interactions }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, ["comparison"])) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const offered = COMPARISONS.filter((c) => chosen.choices.includes(c));
  const items: ChoiceItem[] = offered.map((c) => ({
    key: c,
    label: comparisonText(comparisonValue(c), t),
    checked: sameValue(variable.value, comparisonValue(c)),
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
          if (choice) interactions?.emit(CHANGE_EVENT, { value: comparisonValue(choice) });
        }}
      />
    </div>
  );
}
