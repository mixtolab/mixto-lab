"use client";

/**
 * La hoja de un mes, propia y no la del navegador (ADR 0292). Sirve para elegir un día o los dos
 * extremos de un rango: quien la usa decide qué hace cada día elegido. Cada día es un botón que dice
 * la fecha entera y si está elegido. Se recorre como el selector de fechas de las pautas de ARIA:
 * flechas de a un día o una semana, Inicio y Fin de la semana,
 * Re Pág y Av Pág de a un mes (con Mayúsculas, de a un año), Enter o Espacio para elegir.
 *
 * No trae textos ni formato propios: el idioma y el día en que empieza la semana son los del
 * espacio, y los nombres de los botones llegan ya traducidos.
 */
import { calendarWriter } from "@mixto/core/format";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  addDays,
  addMonths,
  clampDay,
  isDay,
  monthStart,
  monthWeeks,
  weekStartOf,
  withinDays,
} from "./calendar-days";
import { iconButtonClass } from "./classes";
import { cn } from "./cn";
import { Icon } from "./icons";

export interface CalendarLabels {
  readonly previousMonth: string;
  readonly nextMonth: string;
}

export interface CalendarProps {
  /** Cómo se escriben el mes y los días: el formato del espacio (ADR 0229). */
  readonly locale: string;
  /** El día en que empieza la semana, de 1 (lunes) a 7 (domingo). */
  readonly weekStart: number;
  readonly labels: CalendarLabels;
  /** Lo elegido: un día (`from` igual a `to`) o un rango. Vacío, nada. */
  readonly from: string;
  readonly to: string;
  /** Hoy en la zona del espacio, para marcarlo. Sin él, no se marca ningún día. */
  readonly today?: string | undefined;
  readonly min?: string | undefined;
  readonly max?: string | undefined;
  readonly onPick: (day: string) => void;
  /** Lleva el foco al día elegido (o a hoy) al aparecer: así se usa dentro de un cuadro que se abre. */
  readonly autoFocus?: boolean;
}

/** El día al que lleva una tecla desde `focus`, o `null` si la tecla no mueve. */
function moveFrom(focus: string, key: string, shift: boolean, weekStart: number): string | null {
  switch (key) {
    case "ArrowLeft":
      return addDays(focus, -1);
    case "ArrowRight":
      return addDays(focus, 1);
    case "ArrowUp":
      return addDays(focus, -7);
    case "ArrowDown":
      return addDays(focus, 7);
    case "Home":
      return weekStartOf(focus, weekStart);
    case "End":
      return addDays(weekStartOf(focus, weekStart), 6);
    case "PageUp":
      return addMonths(focus, shift ? -12 : -1);
    case "PageDown":
      return addMonths(focus, shift ? 12 : 1);
    default:
      return null;
  }
}

/** Hoy según el reloj de quien mira, solo para saber qué mes abrir cuando no hay nada elegido. */
function localToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function Calendar({
  locale,
  weekStart,
  labels,
  from,
  to,
  today,
  min,
  max,
  onPick,
  autoFocus = false,
}: CalendarProps) {
  const start = isDay(from) ? from : today && isDay(today) ? today : localToday();
  const [focus, setFocus] = useState(() => clampDay(start, min, max));
  const [month, setMonth] = useState(() => monthStart(focus));
  // El foco se mueve con el teclado solo cuando ya estaba en la hoja (o se pidió al abrir).
  const moveFocus = useRef(autoFocus);
  const grid = useRef<HTMLTableElement>(null);
  const title = useId();

  const formats = useMemo(() => calendarWriter(locale), [locale]);
  const weeks = useMemo(() => monthWeeks(month, weekStart), [month, weekStart]);
  const header = weeks[0] ?? [];

  useEffect(() => {
    if (!moveFocus.current) return;
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus();
  }, [focus]);

  const go = (day: string) => {
    const next = clampDay(day, min, max);
    moveFocus.current = true;
    setFocus(next);
    if (monthStart(next) !== month) setMonth(monthStart(next));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTableElement>) => {
    const next = moveFrom(focus, event.key, event.shiftKey, weekStart);
    if (next === null) return;
    event.preventDefault();
    go(next);
  };

  const showMonth = (count: number) => {
    const next = addMonths(month, count);
    setMonth(next);
    // El día con foco pasa al mes que se ve, para que Tab llegue a la hoja que se está mirando.
    moveFocus.current = false;
    setFocus(clampDay(addMonths(focus, count), min, max));
  };

  const low = from && isDay(from) ? from : "";
  const high = to && isDay(to) ? to : low;

  return (
    <div className="flex w-max flex-col gap-2">
      <div className="flex items-center gap-1">
        <p id={title} aria-live="polite" className="m-0 grow px-1 text-support font-strong">
          {formats.month(month)}
        </p>
        <button
          type="button"
          aria-label={labels.previousMonth}
          className={iconButtonClass("ghost", "small")}
          onClick={() => showMonth(-1)}
        >
          <Icon name="previous" />
        </button>
        <button
          type="button"
          aria-label={labels.nextMonth}
          className={iconButtonClass("ghost", "small")}
          onClick={() => showMonth(1)}
        >
          <Icon name="next" />
        </button>
      </div>
      <table
        ref={grid}
        aria-labelledby={title}
        onKeyDown={onKeyDown}
        className="border-separate border-spacing-0.5"
      >
        <thead>
          <tr>
            {header.map((day) => (
              <th
                key={day}
                scope="col"
                abbr={formats.weekdayLong(day)}
                className="h-control-small text-center text-caption font-regular text-muted-foreground"
              >
                {formats.weekdayShort(day)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                const outside = monthStart(day) !== month;
                const edge = day === low || day === high;
                const inside = low !== "" && day > low && day < high;
                const allowed = withinDays(day, min, max);
                return (
                  <td key={day} className="p-0">
                    <button
                      type="button"
                      data-day={day}
                      tabIndex={day === focus ? 0 : -1}
                      disabled={!allowed}
                      aria-label={formats.full(day)}
                      aria-current={day === today ? "date" : undefined}
                      aria-pressed={edge || inside}
                      onClick={() => {
                        setFocus(day);
                        onPick(day);
                      }}
                      className={cn(
                        "numeric inline-flex size-control items-center justify-center rounded-theme text-caption disabled:cursor-not-allowed disabled:opacity-50",
                        edge
                          ? "bg-primary font-emphasis text-primary-foreground"
                          : inside
                            ? "bg-accent text-accent-foreground"
                            : outside
                              ? "text-muted-foreground not-disabled:hover:bg-accent"
                              : "text-foreground not-disabled:hover:bg-accent not-disabled:hover:text-accent-foreground",
                        day === today &&
                          !edge &&
                          "font-emphasis text-primary ring-1 ring-primary ring-inset",
                      )}
                    >
                      {formats.dayNumber(day)}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
