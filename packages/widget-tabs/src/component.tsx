import { Tabs } from "@mixto/ui";
import type { WidgetViewProps } from "@mixto/widgets";
import { useBesideControls } from "@mixto/widgets-kit/beside-controls";
import { boundVariable, CHANGE_EVENT, writesType } from "@mixto/widgets-kit/control";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { readOptions, WRITES } from "./options";

/**
 * The tabs: each one draws its area, which already brings the widgets inside (ADR 0166). Only the
 * open one is mounted, that way what is in the others does not download its code until it is
 * opened.
 *
 * If its `change` event writes a text or choice variable, the open tab comes from that variable and
 * choosing another writes it (ADR 0195): it travels in the address and a link opens on it. Without
 * a variable, the open tab belongs only to whoever looks.
 */
export default function TabsWidget({ options, areas, interactions }: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.tabs");
  const { tabs, sticky } = readOptions(options);
  const beside = useBesideControls();
  const variable = boundVariable(interactions);
  const bound = writesType(variable, WRITES) ? variable : null;
  const value = typeof bound?.value === "string" ? { value: bound.value } : {};
  return (
    <Tabs
      label={t("label")}
      sticky={sticky}
      beside={beside}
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
