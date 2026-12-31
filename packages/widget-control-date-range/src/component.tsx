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

/** The two dates of a fixed range, to fill the sheet; empty if it is not one. */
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
 * The date range (ADR 0292): a chip with the chosen period that opens a box with the shortcuts on
 * the left and, if «Otras fechas» are offered, our own month sheet on the right. On the sheet, the
 * first chosen day is the start and the second the end (if it comes before, they are swapped), and
 * «Aplicar» uses them. A range that is not among those offered (another relative one, from the
 * document or the address) is shown on the chip all the same. A shortcut emits its relative range:
 * the server resolves it in the workspace zone (ADR 0187).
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
  const { locale, words, weekStart, timeZone } = format.environment;
  const summary =
    variable.value === null
      ? { title: t("nothing"), detail: null }
      : periodSummary(variable.value, t, write.of, {
          locale,
          words,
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
 * What the range box holds: the shortcuts and, if «Otras fechas» are offered, the month sheet. It
 * is built on opening the box: the sheet starts with the fixed range being seen, if it is one.
 * `onPicked` reports when something was chosen, to close it.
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
  const { locale, words, weekStart, timeZone } = format.environment;
  const today = useMemo(() => todayIn(timeZone), [timeZone]);
  const variable = boundVariable(interactions);
  const [days, setDays] = useState(() => fixedDays(variable?.value ?? null));
  if (variable === null || !writesType(variable, ["date_range"])) return null;
  const current = shortcutOf(variable.value);
  const offered = RANGE_SHORTCUTS.filter((s) => chosen.shortcuts.includes(s));
  // The place of the check mark is kept only if a shortcut carries it: that way the options stay
  // aligned with each other, and with none chosen (a fixed range) they are not left shifted to the
  // right.
  const marked = current !== null && offered.includes(current);
  const range = fixedRange(days.from, days.to);
  // What is already applied is not applied again.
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
            words={words}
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
                  : // With only one day chosen the last one is missing: it is said, and no range is shown.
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
