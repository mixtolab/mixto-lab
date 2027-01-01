"use client";

/**
 * The bars of a column that can be touched (ADR 0392): each one is some of its rows, and choosing it
 * looks at them. It is a list with several choices, drawn: with the mouse one is touched or several
 * are swept, and with the keyboard the arrows go over them.
 */
import { useTranslations } from "next-intl";
import { type KeyboardEvent, type MouseEvent, useId, useRef, useState } from "react";
import type { ColumnSketch } from "@/lib/dataset-table/column-sketch";
import { useAppFormat } from "@/lib/use-format";

export interface Bar {
  /** What its rows say. */
  readonly name: string;
  readonly count: number;
  /** How many of them are among the ones being looked at; `null`: all of them are seen. */
  readonly seen: number | null;
  readonly chosen: boolean;
}

/** `more`: besides what was already chosen of the column. */
export type OnBars = (first: number, last: number, more: boolean) => void;

/** How far from an empty place its nearest bar is still what was meant. */
const REACH = 3;
/** Half of the widest tip, so that it does not leave the window. */
const TIP_HALF = 96;

export function ColumnBars({
  label,
  bars,
  total,
  onBars,
}: {
  label: string;
  bars: readonly Bar[];
  /** How many rows there are in all, the ones in no bar included. */
  total: number;
  onBars: OnBars;
}) {
  const t = useTranslations("datasets.table.looking");
  const format = useAppFormat();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  /** The one under the mouse, or the one the keyboard is on. */
  const [at, setAt] = useState<number | null>(null);
  /** From where to where it is being swept. */
  const [sweep, setSweep] = useState<readonly [number, number] | null>(null);
  /** The mouse already chose when it was let go: the click that comes after says it again. */
  const decided = useRef(false);
  const top = Math.max(...bars.map((bar) => bar.count));

  const placeOf = (event: MouseEvent): number => {
    const rect = box.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0) return 0;
    const place = Math.floor(((event.clientX - rect.left) / rect.width) * bars.length);
    return Math.min(bars.length - 1, Math.max(0, place));
  };
  /** The bar that was meant: with the thinnest ones, the place beside it is easy to touch. */
  const meant = (place: number): number | null => {
    for (let away = 0; away <= REACH; away += 1) {
      for (const one of [place - away, place + away]) {
        if ((bars[one]?.count ?? 0) > 0) return one;
      }
    }
    return null;
  };
  const choose = (first: number, last: number, event: MouseEvent) => {
    const more = event.ctrlKey || event.metaKey || event.shiftKey;
    if (first !== last) return onBars(Math.min(first, last), Math.max(first, last), more);
    const one = meant(first);
    if (one !== null) onBars(one, one, more);
  };
  const step = (from: number, by: 1 | -1): number => {
    for (let next = from + by; next >= 0 && next < bars.length; next += by) {
      if ((bars[next]?.count ?? 0) > 0) return next;
    }
    return from;
  };
  const onKey = (event: KeyboardEvent) => {
    const now = at ?? step(-1, 1);
    const to = {
      ArrowRight: step(now, 1),
      ArrowLeft: step(now, -1),
      Home: step(-1, 1),
      End: step(bars.length, -1),
    }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      setAt(to);
      if (event.shiftKey && to !== now) onBars(Math.min(to, now), Math.max(to, now), true);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onBars(now, now, event.ctrlKey || event.metaKey);
    } else if (event.key === "Escape") setAt(null);
  };
  const swept = (bar: number) =>
    sweep !== null && bar >= Math.min(...sweep) && bar <= Math.max(...sweep);
  const active = at === null ? undefined : bars[at];

  return (
    <>
      <div
        ref={box}
        role="listbox"
        tabIndex={0}
        aria-label={label}
        aria-multiselectable
        aria-orientation="horizontal"
        aria-activedescendant={at === null ? undefined : `${id}-${at}`}
        className="group/bars flex h-9 cursor-pointer rounded-theme outline-offset-2"
        onFocus={(event) => {
          // With the mouse, what is said is the one under it.
          if (event.currentTarget.matches(":focus-visible")) setAt((now) => now ?? step(-1, 1));
        }}
        onBlur={() => setAt(null)}
        onKeyDown={onKey}
        onPointerDown={(event) => {
          decided.current = false;
          if (event.button !== 0) return;
          const place = placeOf(event);
          setSweep([place, place]);
          if (event.pointerType !== "touch") {
            event.currentTarget.setPointerCapture(event.pointerId);
          }
        }}
        onPointerMove={(event) => {
          // A finger that moves is going through the table.
          if (event.pointerType === "touch") return;
          const place = placeOf(event);
          setAt(meant(place));
          setSweep((now) => (now === null || now[1] === place ? now : [now[0], place]));
        }}
        onPointerLeave={() => setAt(null)}
        onPointerCancel={() => setSweep(null)}
        onPointerUp={(event) => {
          setSweep(null);
          if (sweep === null || event.pointerType === "touch") return;
          decided.current = true;
          choose(sweep[0], sweep[1], event);
        }}
        // A finger, and whoever goes over the page by ear, only click. Without this, the browser
        // gives the click of a finger to the button that is behind.
        onClick={(event) => {
          const again = decided.current;
          decided.current = false;
          if (again) return;
          const own = event.target instanceof Element ? event.target.closest("[data-bar]") : null;
          const place = own === null ? placeOf(event) : Number(own.getAttribute("data-bar"));
          choose(place, place, event);
        }}
      >
        {bars.map(({ name, count, seen, chosen }, bar) => {
          const lit = swept(bar) || (sweep === null && at === bar);
          const height = (many: number) => (many === 0 ? 0 : `max(2px, ${(many / top) * 100}%)`);
          return (
            // biome-ignore lint/a11y/useFocusableInteractive: the list takes the focus and says on which one it is
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: each bar is its place
              key={bar}
              id={`${id}-${bar}`}
              role="option"
              data-bar={bar}
              aria-selected={chosen}
              aria-label={t("bar", {
                name,
                rows: count,
                written: format.number(count),
                share: format.percent(count / total, 1),
              })}
              className="relative h-full min-w-0 flex-1 border-r border-transparent bg-clip-padding"
            >
              <span
                className={`absolute inset-x-0 bottom-0 rounded-t-[1px] ${lit ? "bg-primary/60" : "bg-primary/30"}`}
                style={{ height: height(count) }}
              />
              {/* What was chosen, or what there is here of it. */}
              {(seen ?? (chosen ? count : 0)) === 0 ? null : (
                <span
                  className="absolute inset-x-0 bottom-0 rounded-t-[1px] bg-primary"
                  style={{ height: height(seen ?? count) }}
                />
              )}
            </span>
          );
        })}
      </div>
      {active === undefined || at === null || box.current === null ? null : (
        <BarTip bar={active} total={total} beside={placeOfTip(box.current, at, bars.length)} />
      )}
    </>
  );
}

const placeOfTip = (box: HTMLElement, bar: number, bars: number) => {
  const { left, width, bottom } = box.getBoundingClientRect();
  const middle = left + (width * (bar + 0.5)) / bars;
  const most = Math.max(TIP_HALF, window.innerWidth - TIP_HALF);
  return { left: Math.min(most, Math.max(TIP_HALF, middle)), top: bottom + 4 };
};

/** What a bar is, beside it. Whoever hears the page already heard it: it is the name of the bar. */
function BarTip({
  bar: { name, count, seen },
  total,
  beside,
}: {
  bar: Bar;
  total: number;
  beside: { readonly left: number; readonly top: number };
}) {
  const t = useTranslations("datasets.table.looking");
  const format = useAppFormat();
  const line = (said: string, value: string) => (
    <span className="flex justify-between gap-4">
      <span className="opacity-75">{said}</span>
      <span className="numeric">{value}</span>
    </span>
  );
  return (
    <span
      aria-hidden
      data-bar-tip
      className="pointer-events-none fixed layer-popover flex w-48 -translate-x-1/2 flex-col gap-0.5 rounded-theme bg-foreground px-2.5 py-2 text-caption font-regular text-background shadow-floating"
      style={beside}
    >
      <span className="line-clamp-3 font-emphasis break-words">{name}</span>
      {line(t("rows"), format.number(count))}
      {line(t("share"), format.percent(count / total, 1))}
      {seen === null ? null : line(t("seen"), format.number(seen))}
    </span>
  );
}

/** The bars of a drawing, with what each one is. `null`: there are none to touch. */
export function barsToTouch(
  sketch: ColumnSketch,
  say: (bar: number) => string,
  chosen: readonly number[],
  seen: Uint32Array | null,
): readonly Bar[] | null {
  const counts = countsOf(sketch);
  return counts === null
    ? null
    : counts.map((count, bar) => ({
        name: say(bar),
        count,
        seen: seen === null ? null : (seen[bar] ?? 0),
        chosen: chosen.includes(bar),
      }));
}

/** How many rows each bar has; `null` if there is nothing worth drawing. */
export function countsOf(sketch: ColumnSketch): readonly number[] | null {
  if (sketch.kind === "none") return null;
  if (sketch.kind === "range") return sketch.bars;
  // With every name different, bars of one row each would say nothing.
  return sketch.top[0]?.count === 1 && sketch.distinct > 1
    ? null
    : sketch.top.map((one) => one.count);
}
