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
import { FilterChip } from "@mixto/widgets-kit/filter-chip";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import { readOptions, SEARCH_FROM, WRITES } from "./options";

const ALL = "all";
const keyOf = (value: OptionValue) => `${typeof value}:${value}`;

/**
 * The picker: a chip that says the variable's label and what is chosen, and opens a box with the
 * search (if there are many options) and the list (ADR 0292). With a list variable several are
 * chosen and the box stays open; with the others, one, and it closes on choosing. Choosing emits
 * `change` with the new value; what is written and what is cleared is resolved by the viewer with
 * the document (ADR 0195). Every text comes from the language keys and every value, from the format
 * function.
 */
export default function ControlSelect(props: WidgetViewProps<ReactNode>) {
  const { data, format, options, interactions } = props;
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const [open, setOpen] = useState(false);
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, WRITES)) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const { options: all } = controlChoices(variable, data?.main, write.of);
  const picked = chosenValues(variable);
  // What is chosen may not be among the options that arrived (it came from the address): it is
  // written all the same, as it arrives.
  const labelOf = (value: unknown) => all.find((o) => o.value === value)?.label ?? String(value);
  const summary =
    picked.length === 0
      ? chosen.allLabel || t("all")
      : picked.length === 1
        ? labelOf(picked[0])
        : t("picked", { count: picked.length });

  return (
    <FilterChip
      label={variable.label}
      showLabel={chosen.showLabel}
      value={summary}
      open={open}
      onOpenChange={setOpen}
      menu
    >
      <SelectChoices view={props} onPicked={() => setOpen(false)} />
    </FilterChip>
  );
}

/**
 * What the picker box holds: the search (if there are many options) and the list. With a single
 * option to choose, `onPicked` reports on choosing to close it.
 */
export function SelectChoices({
  view,
  onPicked,
}: {
  /** The same thing the widget receives. */
  readonly view: WidgetViewProps<ReactNode>;
  readonly onPicked?: () => void;
}) {
  const { data, format, locale, options, interactions } = view;
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const [query, setQuery] = useState("");
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, WRITES)) return null;
  const { options: all, truncated } = controlChoices(variable, data?.main, write.of);
  const multiple = variable.type === "list";
  const searching =
    chosen.search === "always" || (chosen.search === "auto" && all.length >= SEARCH_FROM);
  const shown = searching ? searchOptions(all, query, locale) : all;
  const picked = chosenValues(variable);
  const byKey = new Map(shown.map((o) => [keyOf(o.value), o.value]));
  const offerAll = !multiple && chosen.allowAll && variable.type !== "field";
  const items: ChoiceItem[] = [
    ...(offerAll
      ? [{ key: ALL, label: chosen.allLabel || t("all"), checked: variable.value === null }]
      : []),
    ...shown.map((o) => ({
      key: keyOf(o.value),
      label: o.label,
      checked: picked.includes(o.value),
    })),
  ];
  const pick = (key: string) => {
    const value = key === ALL ? null : byKey.get(key);
    if (value === undefined) return;
    if (!multiple) onPicked?.();
    interactions?.emit(CHANGE_EVENT, { value: pickValue(variable, value) });
  };

  return (
    <div className="flex max-h-80 w-55 max-w-full min-w-0 flex-col">
      <ChoiceGroup
        legend={variable.label}
        showLegend={false}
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
