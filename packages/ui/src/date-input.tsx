"use client";

/**
 * Our own date field (ADR 0292): a button that says the date with the workspace format and opens
 * the month sheet (`Calendar`). It is used like an `<input type="date">`: `value` or `defaultValue`
 * in `yyyy-mm-dd`, `name`, `required`, `min`, `max` and `onChange`, which arrives with the browser
 * field as always. That field stays on the page, hidden, and keeps the value (`native-value.ts`).
 */
import { calendarWriter } from "@mixto/core/calendar";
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
  /**
   * The button that leaves the field empty. Without it, it is not offered (nor if it is required).
   */
  readonly clear?: string | undefined;
}

export type DateInputProps = Omit<ComponentProps<"input">, "type" | "size" | "style"> & {
  /** How the date is written: the workspace format (ADR 0229). */
  locale: string;
  /** The language months and days are named in, if it is another one (ADR 0372). */
  words?: string | undefined;
  /** The day the week starts, from 1 (Monday) to 7 (Sunday). */
  weekStart: number;
  labels: DateInputLabels;
  /** Today in the workspace zone, to mark it on the sheet. */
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
  words,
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
  const writer = useMemo(() => calendarWriter({ locale, words }), [locale, words]);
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
            // A combobox and not a button: that way the screen reader says the chosen date as its
            // value, and the name the label gives it does not cover it.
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
              words={words}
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
