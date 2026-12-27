import type { WidgetViewProps } from "@mixto/widgets";
import { ChoiceGroup } from "@mixto/widgets-kit/choice-group";
import { boundVariable, CHANGE_EVENT, writesType } from "@mixto/widgets-kit/control";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { GRAINS, readOptions, shownGrains } from "./options";

/**
 * El selector de granularidad: una fila de opciones, como los chips de Tinta. Elegir emite
 * `change` con la granularidad; la variable la escribe el visor (ADR 0195).
 */
export default function ControlGranularity({ options, interactions }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, ["granularity"])) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const grains = shownGrains(chosen.grains);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ChoiceGroup
        legend={variable.label}
        showLegend={chosen.showLabel}
        multiple={false}
        look="segments"
        items={grains.map((grain) => ({
          key: grain,
          label: t(`grain.${grain}`),
          checked: variable.value === grain,
        }))}
        onPick={(key) => {
          const grain = GRAINS.find((g) => g === key);
          if (grain) interactions?.emit(CHANGE_EVENT, { value: grain });
        }}
      />
    </div>
  );
}
