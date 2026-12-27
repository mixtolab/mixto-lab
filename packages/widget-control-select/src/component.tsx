import { inputClass } from "@mixto/ui";
import type { WidgetViewProps } from "@mixto/widgets";
import { ChoiceGroup, type ChoiceItem } from "@mixto/widgets-kit/choice-group";
import {
  boundVariable,
  CHANGE_EVENT,
  chosenValues,
  controlChoices,
  type OptionValue,
  pickValue,
  searchOptions,
  writesType,
} from "@mixto/widgets-kit/control";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import { readOptions, SEARCH_FROM, WRITES } from "./options";

const ALL = "all";
const keyOf = (value: OptionValue) => `${typeof value}:${value}`;

/**
 * El selector: la etiqueta de la variable, la búsqueda (si hay muchas opciones) y la lista. Con
 * una variable de lista se eligen varias; con las demás, una. Elegir emite `change` con el valor
 * nuevo; qué se escribe y qué se limpia lo resuelve el visor con el documento (ADR 0195). Todo
 * texto sale de las claves de idioma y todo valor, de la función de formato.
 */
export default function ControlSelect({
  data,
  format,
  locale,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const [query, setQuery] = useState("");
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, WRITES)) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const { options: all, truncated } = controlChoices(variable, data?.main, write.of);
  const multiple = variable.type === "list";
  const searching =
    chosen.search === "always" || (chosen.search === "auto" && all.length >= SEARCH_FROM);
  const shown = searching ? searchOptions(all, query, locale) : all;
  const picked = chosenValues(variable);
  const byKey = new Map(shown.map((o) => [keyOf(o.value), o.value]));
  const offerAll = !multiple && chosen.allowAll && variable.type !== "field";
  const items: ChoiceItem[] = [
    ...(offerAll ? [{ key: ALL, label: t("all"), checked: variable.value === null }] : []),
    ...shown.map((o) => ({
      key: keyOf(o.value),
      label: o.label,
      checked: picked.includes(o.value),
    })),
  ];
  const pick = (key: string) => {
    const value = key === ALL ? null : byKey.get(key);
    if (value === undefined) return;
    interactions?.emit(CHANGE_EVENT, { value: pickValue(variable, value) });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ChoiceGroup
        legend={variable.label}
        showLegend={chosen.showLabel}
        multiple={multiple}
        look="list"
        items={items}
        onPick={pick}
        lead={
          searching ? (
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t("search", { name: variable.label })}
              placeholder={t("searchPlaceholder")}
              className={inputClass}
            />
          ) : null
        }
        after={
          <>
            {shown.length === 0 && all.length > 0 ? (
              <p role="status" className="m-0 px-2 text-caption text-muted-foreground">
                {t("noMatch")}
              </p>
            ) : null}
            {multiple && picked.length > 0 ? (
              <p className="numeric m-0 text-caption text-muted-foreground">
                {t("picked", { count: picked.length })}
              </p>
            ) : null}
            {truncated ? (
              <p className="m-0 text-caption text-muted-foreground">
                {t("truncated", { count: all.length })}
              </p>
            ) : null}
          </>
        }
      />
    </div>
  );
}
