import { type RefObject, useLayoutEffect, useState } from "react";

/** One of the measures of a box on the page; `null` until it is there. */
function useMeasured(
  ref: RefObject<HTMLElement | null>,
  side: "clientHeight" | "clientWidth",
): number | null {
  const [size, setSize] = useState<number | null>(null);
  useLayoutEffect(() => {
    const { current } = ref;
    if (!current) return;
    const measure = () => setSize(current[side]);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(current);
    return () => observer.disconnect();
  }, [ref, side]);
  return size;
}

/** How tall a box is on the page; `null` until it is there. */
export const useHeight = (ref: RefObject<HTMLElement | null>) => useMeasured(ref, "clientHeight");
/** How wide it is. */
export const useWidth = (ref: RefObject<HTMLElement | null>) => useMeasured(ref, "clientWidth");
