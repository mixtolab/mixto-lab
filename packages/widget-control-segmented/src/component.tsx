import type { WidgetViewProps } from "@mixto/widgets";
import { ChoiceGroup, type ChoiceItem } from "@mixto/widgets-kit/choice-group";
import {
  boundVariable,
  CHANGE_EVENT,
  type ControlOption,
  controlChoices,
  writesType,
} from "@mixto/widgets-kit/control";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { readOptions, SEGMENTS_MAX, WRITES } from "./options";

const ALL = "all";
type Value = string | number | boolean;
const keyOf = (value: Value) => `${typeof value}:${value}`;

/**
 * The segmented control: the options in a row that wraps by itself, like Tinta's chips, only one
 * chosen. Choosing emits `change` with the value; the variable is written by the viewer (ADR 0195).
 */
export default function ControlSegmented({
  data,
  format,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, WRITES)) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const all: readonly { readonly value: Value; readonly label: string }[] =
    variable.type === "boolean"
      ? [
          { value: true, label: t("yes") },
          { value: false, label: t("no") },
        ]
      : controlChoices(variable, data?.main, write.of).options.map((o: ControlOption) => o);
  const shown = all.slice(0, SEGMENTS_MAX);
  const byKey = new Map(shown.map((o) => [keyOf(o.value), o.value]));
  const offerAll = chosen.allowAll && variable.type !== "field";
  const items: ChoiceItem[] = [
    ...(offerAll ? [{ key: ALL, label: t("all"), checked: variable.value === null }] : []),
    ...shown.map((o) => ({
      key: keyOf(o.value),
      label: o.label,
      checked: variable.value === o.value,
    })),
  ];
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ChoiceGroup
        legend={variable.label}
        showLegend={chosen.showLabel}
        multiple={false}
        look="segments"
        items={items}
        onPick={(key) => {
          const value = key === ALL ? null : byKey.get(key);
          if (value !== undefined) interactions?.emit(CHANGE_EVENT, { value });
        }}
        after={
          all.length > shown.length ? (
            <p className="m-0 text-caption text-muted-foreground">
              {t("truncated", { count: shown.length })}
            </p>
          ) : null
        }
      />
    </div>
  );
}
