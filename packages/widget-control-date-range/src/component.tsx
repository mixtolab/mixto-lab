import { buttonClass, Calendar, Icon, isDay } from "@mixto/ui";
import type { WidgetViewProps } from "@mixto/widgets";
import { boundVariable, CHANGE_EVENT, writesType } from "@mixto/widgets-kit/control";
import {
  dayText,
  periodSummary,
  RANGE_SHORTCUTS,
  rangeText,
  SHORTCUT_VALUE,
  shortcutOf,
} from "@mixto/widgets-kit/control-text";
import { FilterChip } from "@mixto/widgets-kit/filter-chip";
import { writers } from "@mixto/widgets-kit/numbers";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import { fixedRange, readOptions, todayIn } from "./options";

/** Las dos fechas de un rango fijo, para llenar la hoja; vacías si no lo es. */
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

const OPTION =
  "flex min-h-control w-full cursor-pointer items-center gap-2 rounded-theme px-2 text-left text-body text-foreground hover:bg-accent hover:text-accent-foreground aria-pressed:font-emphasis max-md:min-h-touch";

/**
 * El rango de fechas (ADR 0292): una ficha con el período elegido que abre un cuadro con los
 * atajos a la izquierda y, si se ofrecen «Otras fechas», la hoja del mes propia a la derecha. En
 * la hoja, el primer día elegido es el inicio y el segundo el término (si va antes, se dan
 * vuelta), y «Aplicar» los usa. Un rango que no es de los ofrecidos (otro relativo, desde el
 * documento o la dirección) se muestra igual en la ficha. Un atajo emite su rango relativo: lo
 * resuelve el servidor en la zona del espacio (ADR 0187).
 */
export default function ControlDateRange(props: WidgetViewProps<ReactNode>) {
  const { format, options, interactions } = props;
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const [open, setOpen] = useState(false);
  const variable = boundVariable(interactions);
  if (variable === null || !writesType(variable, ["date_range"])) {
    return <p className="m-0 text-caption text-muted-foreground">{t("unbound")}</p>;
  }
  const { locale, weekStart, timeZone } = format.environment;
  const summary =
    variable.value === null
      ? { title: t("nothing"), detail: null }
      : periodSummary(variable.value, t, write.of, {
          locale,
          weekStart,
          today: todayIn(timeZone),
        });
  return (
    <div className="flex min-w-0">
      <FilterChip
        label={variable.label}
        showLabel={chosen.showLabel}
        value={summary.title}
        detail={summary.detail}
        open={open}
        onOpenChange={setOpen}
        lead={<Icon name="calendar" className="size-3.5 shrink-0" />}
      >
        <RangePanel
          format={format}
          options={options}
          interactions={interactions}
          onPicked={() => setOpen(false)}
        />
      </FilterChip>
    </div>
  );
}

/**
 * Lo que tiene el cuadro del rango: los atajos y, si se ofrecen «Otras fechas», la hoja del mes.
 * Se arma al abrir el cuadro: la hoja parte con el rango fijo que se está viendo, si lo es.
 * `onPicked` avisa cuando algo se eligió, para cerrarlo.
 */
export function RangePanel({
  format,
  options,
  interactions,
  onPicked,
}: Pick<WidgetViewProps<ReactNode>, "format" | "options" | "interactions"> & {
  readonly onPicked?: () => void;
}) {
  const t = useTranslations("widgets.controls");
  const chosen = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const { locale, weekStart, timeZone } = format.environment;
  const today = useMemo(() => todayIn(timeZone), [timeZone]);
  const variable = boundVariable(interactions);
  const [days, setDays] = useState(() => fixedDays(variable?.value ?? null));
  if (variable === null || !writesType(variable, ["date_range"])) return null;
  const current = shortcutOf(variable.value);
  const offered = RANGE_SHORTCUTS.filter((s) => chosen.shortcuts.includes(s));
  // El lugar del visto bueno se guarda solo si un atajo lo lleva: así las opciones quedan
  // alineadas entre sí, y sin ninguno elegido (un rango fijo) no quedan corridas a la derecha.
  const marked = current !== null && offered.includes(current);
  const range = fixedRange(days.from, days.to);
  // Lo que ya está aplicado no se vuelve a aplicar.
  const applied = fixedDays(variable.value);
  const same = range !== null && applied.from === range.from && applied.to === range.to;
  const pickDay = (day: string) => {
    if (!isDay(days.from) || isDay(days.to)) {
      setDays({ from: day, to: "" });
    } else {
      setDays(day < days.from ? { from: day, to: days.from } : { from: days.from, to: day });
    }
  };

  return (
    <div className="flex max-w-full flex-col gap-3 md:flex-row">
      <div className="flex min-w-40 flex-col">
        {offered.map((shortcut) => (
          <button
            key={shortcut}
            type="button"
            aria-pressed={current === shortcut}
            className={OPTION}
            onClick={() => {
              onPicked?.();
              interactions?.emit(CHANGE_EVENT, { value: SHORTCUT_VALUE[shortcut] });
            }}
          >
            {marked ? (
              <span className="inline-flex size-4 shrink-0 items-center justify-center">
                {current === shortcut ? <Icon name="check" /> : null}
              </span>
            ) : null}
            {rangeText(SHORTCUT_VALUE[shortcut], t, write.of)}
          </button>
        ))}
      </div>
      {chosen.custom ? (
        <form
          aria-label={t("range.custom")}
          className="flex flex-col gap-2 border-t-(length:--mx-border-thin) pt-3 md:border-t-0 md:border-l-(length:--mx-border-thin) md:pt-0 md:pl-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (range === null) return;
            onPicked?.();
            interactions?.emit(CHANGE_EVENT, { value: range });
          }}
        >
          <Calendar
            locale={locale}
            weekStart={weekStart}
            today={today}
            from={days.from}
            to={days.to}
            labels={{
              previousMonth: t("range.previousMonth"),
              nextMonth: t("range.nextMonth"),
            }}
            onPick={pickDay}
          />
          <div className="flex items-center justify-between gap-2">
            <p role="status" className="numeric m-0 text-caption text-muted-foreground">
              {!isDay(days.from)
                ? t("range.pickFrom")
                : isDay(days.to)
                  ? rangeText({ kind: "fixed", from: days.from, to: days.to }, t, write.of)
                  : // Con un solo día elegido falta el último: se dice, y no se muestra un rango.
                    t("range.pickTo", { from: dayText(days.from, write.of) })}
            </p>
            <button
              type="submit"
              className={buttonClass("primary", "small")}
              disabled={range === null || same}
            >
              {t("range.apply")}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
