"use client";

/**
 * Un campo de fecha propio (ADR 0292): un botón que dice la fecha con el formato del espacio y abre
 * la hoja del mes (`Calendar`). Se usa como un `<input type="date">`: `value` o `defaultValue` en
 * `aaaa-mm-dd`, `name`, `required`, `min`, `max` y `onChange`, que llega con el campo del navegador
 * como siempre. Ese campo sigue en la página, escondido, y guarda el valor (`native-value.ts`).
 */
import { calendarWriter } from "@mixto/core/format";
import * as Radix from "@radix-ui/react-popover";
import { type ComponentProps, useMemo, useRef, useState } from "react";
import { Calendar, type CalendarLabels } from "./calendar";
import { isDay } from "./calendar-days";
import {
  buttonClass,
  type ControlSize,
  chipClass,
  popoverContentClass,
  selectClass,
} from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";
import { hiddenNativeClass, popupName, useFocusOnButton, useNativeValue } from "./native-value";

export interface DateInputLabels extends CalendarLabels {
  /** El botón que deja el campo vacío. Sin él, no se ofrece (tampoco si es obligatorio). */
  readonly clear?: string | undefined;
}

export type DateInputProps = Omit<ComponentProps<"input">, "type" | "size" | "style"> & {
  /** Cómo se escribe la fecha y se nombran mes y días: el formato del espacio (ADR 0229). */
  locale: string;
  /** El día en que empieza la semana, de 1 (lunes) a 7 (domingo). */
  weekStart: number;
  labels: DateInputLabels;
  /** Hoy en la zona del espacio, para marcarlo en la hoja. */
  today?: string | undefined;
  size?: ControlSize;
};

export function DateInput({
  id,
  className,
  value,
  defaultValue,
  disabled,
  required,
  min,
  max,
  locale,
  weekStart,
  labels,
  today,
  size = "default",
  placeholder,
  title,
  onFocus,
  onBlur,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  ...native
}: DateInputProps) {
  const ref = useRef<HTMLInputElement>(null);
  const [chosen, pick] = useNativeValue(
    ref,
    value === undefined ? undefined : String(value),
    defaultValue === undefined ? "" : String(defaultValue),
  );
  const button = useRef<HTMLButtonElement>(null);
  useFocusOnButton(ref, button);
  const [open, setOpen] = useState(false);
  const [dialogName, setDialogName] = useState<string | undefined>(undefined);
  const openWith = (next: boolean) => {
    if (next) setDialogName(popupName(button.current, ariaLabel));
    setOpen(next);
  };
  const writer = useMemo(() => calendarWriter(locale), [locale]);
  const low = typeof min === "string" ? min : undefined;
  const high = typeof max === "string" ? max : undefined;
  const shown = isDay(chosen) ? writer.date(chosen) : (placeholder ?? "");

  return (
    <>
      <input
        {...native}
        ref={ref}
        type="date"
        value={value}
        defaultValue={defaultValue}
        disabled={disabled}
        required={required}
        min={min}
        max={max}
        tabIndex={-1}
        aria-hidden="true"
        className={hiddenNativeClass}
      />
      <Radix.Root open={open} onOpenChange={openWith}>
        <Radix.Trigger asChild>
          <button
            ref={button}
            type="button"
            id={id}
            // Un cuadro combinado y no un botón: así el lector de pantalla dice la fecha elegida
            // como su valor, y no la tapa el nombre que le da la etiqueta.
            role="combobox"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-required={required || undefined}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid}
            title={title}
            disabled={disabled}
            onFocus={onFocus as ComponentProps<"button">["onFocus"]}
            onBlur={onBlur as ComponentProps<"button">["onBlur"]}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                openWith(true);
              }
            }}
            data-placeholder={isDay(chosen) ? undefined : true}
            className={cn(
              size === "small" ? cn(chipClass(false), "justify-between") : selectClass,
              className,
            )}
          >
            <span className="numeric min-w-0 truncate">{shown}</span>
            <Icon name="calendar" className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </Radix.Trigger>
        <Radix.Portal>
          <Radix.Content
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onOpenAutoFocus={(event) => event.preventDefault()}
            aria-labelledby={ariaLabelledBy}
            aria-label={ariaLabelledBy ? undefined : dialogName}
            className={cn(popoverContentClass, "flex flex-col gap-2")}
          >
            <Calendar
              locale={locale}
              weekStart={weekStart}
              labels={labels}
              from={chosen}
              to={chosen}
              today={today}
              min={low}
              max={high}
              autoFocus
              onPick={(day) => {
                setOpen(false);
                if (day !== chosen) pick(day);
              }}
            />
            {labels.clear && !required && isDay(chosen) ? (
              <button
                type="button"
                className={cn(buttonClass("ghost", "small"), "self-start")}
                onClick={() => {
                  setOpen(false);
                  pick("");
                }}
              >
                {labels.clear}
              </button>
            ) : null}
          </Radix.Content>
        </Radix.Portal>
      </Radix.Root>
    </>
  );
}
