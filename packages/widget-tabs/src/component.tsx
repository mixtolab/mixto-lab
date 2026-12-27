import { Tabs } from "@mixto/ui";
import type { WidgetViewProps } from "@mixto/widgets";
import { boundVariable, CHANGE_EVENT, writesType } from "@mixto/widgets-kit/control";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { readOptions, WRITES } from "./options";

/**
 * Las pestañas: cada una dibuja su área, que ya trae los widgets de adentro (ADR 0166). Solo la
 * abierta se monta, así lo que está en las demás no baja su código hasta que se abre.
 *
 * Si su evento `change` escribe una variable de texto o de elección, la pestaña abierta sale de
 * esa variable y elegir otra la escribe (ADR 0195): viaja en la dirección y un enlace abre en
 * ella. Sin variable, la pestaña abierta es solo de quien mira.
 */
export default function TabsWidget({ options, areas, interactions }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.tabs");
  const { tabs, sticky } = readOptions(options);
  const variable = boundVariable(interactions);
  const bound = writesType(variable, WRITES) ? variable : null;
  const value = typeof bound?.value === "string" ? { value: bound.value } : {};
  return (
    <Tabs
      label={t("label")}
      sticky={sticky}
      items={tabs.map((tab) => ({ id: tab.id, label: tab.label, content: areas[tab.id] ?? null }))}
      {...(bound === null
        ? {}
        : {
            ...value,
            onValueChange: (id: string) => interactions?.emit(CHANGE_EVENT, { value: id }),
          })}
    />
  );
}
