import { buttonClass, inputClass } from "@mixto/ui";
import type { WidgetViewProps } from "@mixto/widgets";
import { ChoiceGroup, type ChoiceItem } from "@mixto/widgets-kit/choice-group";
import { boundVariable, CHANGE_EVENT, writesType } from "@mixto/widgets-kit/control";
import {
  RANGE_SHORTCUTS,
  rangeText,
  SHORTCUT_VALUE,
  shortcutOf,
} from "@mixto/widgets-kit/control-text";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useMemo, useState } from "react";
import { fixedRange, readOptions } from "./options";

const CUSTOM = "custom";
const CURRENT = "current";

/** Las dos fechas de un rango fijo, para llenar el formulario; vacías si no lo es. */
function fixedDays(value: unknown): { from: string; to: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return { from: "", to: "" };
  const from = Reflect.get(value, "from");
  const to = Reflect.get(value, "to");
  return Reflect.get(value, "kind") === "fixed" &&
    typeof from === "string" &&
    typeof to === "string"
    ? { from, to }
    : { from: "", to: "" };
}

/**
 * El rango de fechas: los atajos en una fila, como los chips de Tinta, y «Otras fechas», que abre
 * dos fechas y «Aplicar». Un rango que no es de los ofrecidos (otro relativo, desde el documento o
 * la dirección) se muestra también, elegido. Un atajo emite su rango relativo: lo resuelve el
 * servidor en la zona del espacio (ADR 0187).
 */
export default function ControlDateRange({
  format,
  options,
  interactions,
}: WidgetViewProps<ReactNode>) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState({ from: "", to: "" });
  const fromId = useId();
  const toId = useId();
  const errorId = useId();
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, ["date_range"])) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const current = shortcutOf(variable.value);
  const isFixed = fixedDays(variable.value).from !== "";
  const offered = RANGE_SHORTCUTS.filter((s) => chosen.shortcuts.includes(s));
  const items: ChoiceItem[] = offered.map((s) => ({
    key: s,
    label: rangeText(SHORTCUT_VALUE[s], t, write.of),
    checked: current === s,
  }));
  const shown = items.some((item) => item.checked) || (isFixed && chosen.custom);
  if (variable.value !== null && !shown) {
    items.push({ key: CURRENT, label: rangeText(variable.value, t, write.of), checked: true });
  }
  if (chosen.custom) {
    items.push({
      key: CUSTOM,
      label: isFixed ? rangeText(variable.value, t, write.of) : t("range.custom"),
      checked: open || isFixed,
    });
  }
  // Con un rango fijo elegido, sus dos fechas quedan a la vista para cambiarlas: su opción ya está
  // marcada y volver a marcarla no avisa nada.
  const editing = open || (isFixed && chosen.custom);
  const values = open ? days : fixedDays(variable.value);
  const edit = (next: { from: string; to: string }) => {
    setDays(next);
    setOpen(true);
  };
  const range = fixedRange(values.from, values.to);
  const badOrder = values.from !== "" && values.to !== "" && range === null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <ChoiceGroup
        legend={variable.label}
        showLegend={chosen.showLabel}
        multiple={false}
        look="segments"
        items={items}
        onPick={(key) => {
          if (key === CUSTOM) {
            setDays(fixedDays(variable.value));
            setOpen(true);
            return;
          }
          const shortcut = RANGE_SHORTCUTS.find((s) => s === key);
          if (!shortcut) return;
          setOpen(false);
          interactions?.emit(CHANGE_EVENT, { value: SHORTCUT_VALUE[shortcut] });
        }}
      />
      {editing ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (range === null) return;
            setOpen(false);
            interactions?.emit(CHANGE_EVENT, { value: range });
          }}
        >
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={fromId} className="text-caption text-muted-foreground">
              {t("range.from")}
            </label>
            <input
              id={fromId}
              type="date"
              required
              value={values.from}
              aria-invalid={badOrder ? true : undefined}
              aria-describedby={badOrder ? errorId : undefined}
              onChange={(event) => edit({ ...values, from: event.target.value })}
              className={inputClass}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={toId} className="text-caption text-muted-foreground">
              {t("range.to")}
            </label>
            <input
              id={toId}
              type="date"
              required
              value={values.to}
              aria-invalid={badOrder ? true : undefined}
              aria-describedby={badOrder ? errorId : undefined}
              onChange={(event) => edit({ ...values, to: event.target.value })}
              className={inputClass}
            />
          </div>
          <button
            type="submit"
            className={buttonClass("secondary")}
            disabled={range === null || (!open && isFixed)}
          >
            {t("range.apply")}
          </button>
          {badOrder ? (
            <p id={errorId} role="alert" className="m-0 w-full text-caption text-danger">
              {t("range.badOrder")}
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
