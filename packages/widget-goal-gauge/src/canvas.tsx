/**
 * The box of a drawing made here, over the columns of its figures (ADR 0367). It is drawn in the
 * pixels it takes on the page, so that what is written in it keeps the size of the theme.
 */
import { EntranceContext } from "@mixto/widgets-kit/entrance";
import type { PlotChart } from "@mixto/widgets-kit/plot-columns";
import {
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useHeight } from "./measured";
import type { Place } from "./shape";

/** How much a drawing takes, in pixels. */
export interface Size {
  readonly across: number;
  readonly down: number;
}

/** How a layer arrives: uncovered from left to right, with the last figures, or with the box. */
export type Arrival = "line" | "column";

export function Layer({
  size: { across, down },
  arrives,
  children,
}: {
  size: Size;
  arrives?: Arrival | undefined;
  children: ReactNode;
}) {
  return (
    <div
      data-enter={arrives}
      data-enter-at={arrives === "column" ? 1 : undefined}
      className="absolute inset-0"
    >
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${across} ${down}`}
        className="block size-full overflow-visible fill-none"
      >
        {children}
      </svg>
    </div>
  );
}

export interface Drawn {
  readonly size: Size;
  /** The column somebody points at. */
  readonly lit: number | null;
}

export function Canvas({
  across,
  plot: { onPoint, pointing },
  places,
  children,
}: {
  across: number;
  plot: PlotChart;
  /** Where the line is in each column, and where the column is if there is nothing in it. */
  places: (height: number) => readonly { readonly x: number; readonly at: Place | null }[];
  children: (drawn: Drawn) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const entrance = useContext(EntranceContext);
  const height = useHeight(box);
  const [lit, setLit] = useState<number | null>(null);
  const drawn = height !== null && height > 0;
  // It is drawn once its box is measured: it was not there when the cell began.
  useLayoutEffect(() => {
    if (drawn && box.current) entrance?.late(box.current);
  }, [drawn, entrance]);
  const known = useMemo(() => (height === null ? [] : places(height)), [height, places]);
  useEffect(() => {
    let last: number | null = null;
    const point = (index: number | null) => {
      if (index === last) return;
      last = index;
      setLit(index);
      const one = index === null ? undefined : known[index];
      const marks = known.flatMap(({ at }) => (at ? [at] : []));
      onPoint(one && index !== null ? { index, x: one.x, marks } : null);
    };
    pointing.current = point;
    return () => {
      pointing.current = null;
    };
  }, [known, onPoint, pointing]);
  return (
    <div ref={box} data-goal-drawing="" className="absolute inset-0">
      {drawn ? children({ size: { across, down: height }, lit }) : null}
    </div>
  );
}
