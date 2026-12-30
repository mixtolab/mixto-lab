"use client";

/**
 * The mark of what is chosen slides from one option to the next, so that it is seen what changed
 * (ADR 0305). The mark is the `::before` of the chosen option: it is drawn where it ends up, and
 * only the way there is moved, with the browser's own animations and no `style` attribute (ADR
 * 0058). With reduced motion it is simply in its place.
 */
import { durationScale, easingScale } from "@mixto/core/motion";
import { type RefObject, useLayoutEffect, useRef } from "react";

const CHOSEN =
  '[aria-selected="true"],[aria-current="page"],[aria-pressed="true"],[data-chosen="true"]';

interface Place {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** `ref` goes on the box of the options; `chosen` says which one is chosen. */
export function useSlidingMark<Box extends HTMLElement>(
  chosen: string | null | undefined,
): RefObject<Box | null> {
  const box = useRef<Box>(null);
  const last = useRef<{ chosen: typeof chosen; place: Place } | null>(null);
  useLayoutEffect(() => {
    const option = box.current?.querySelector(CHOSEN);
    if (!box.current || !option) {
      last.current = null;
      return;
    }
    // From the box and not from the screen: the page may have scrolled in between.
    const around = box.current.getBoundingClientRect();
    const own = option.getBoundingClientRect();
    const place = {
      left: own.left - around.left + box.current.scrollLeft,
      top: own.top - around.top + box.current.scrollTop,
      width: own.width,
      height: own.height,
    };
    const before = last.current;
    last.current = { chosen, place };
    if (!before || before.chosen === chosen || own.width === 0 || before.place.width === 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const from = before.place;
    option.animate?.(
      [
        {
          transform: `translate(${from.left - place.left}px, ${from.top - place.top}px)`,
          width: `${from.width}px`,
          offset: 0,
        },
      ],
      {
        pseudoElement: "::before",
        duration: durationScale.slide,
        easing: `cubic-bezier(${easingScale.arrive.join(",")})`,
      },
    );
  }, [chosen]);
  return box;
}
