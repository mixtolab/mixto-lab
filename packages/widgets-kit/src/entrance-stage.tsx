"use client";

/**
 * Where the content of a cell arrives (ADR 0302). The viewer puts it around the component of the
 * widget, inside its waiting boundaries: it is mounted when there is something to draw, and again
 * each time the data are asked for with other values. That is what decides that the entrance plays,
 * so drawing again with the same data repeats nothing.
 */
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createEntrance, EntranceContext } from "./entrance";

/** Whether the cell has already been seen with something in it: one per cell, for its whole life. */
export function useEntranceMemory(): RefObject<boolean> {
  return useRef(false);
}

export function EntranceStage({
  cell,
  memory,
  children,
}: {
  cell: RefObject<HTMLElement | null>;
  memory: RefObject<boolean>;
  children: ReactNode;
}) {
  const [entrance] = useState(createEntrance);
  // Before painting: what is going to arrive is never seen in its place first.
  useLayoutEffect(() => {
    const element = cell.current;
    if (!element) return;
    return entrance.begin(element, memory.current ? "data" : "open", () => {
      memory.current = true;
    });
  }, [entrance, cell, memory]);
  return <EntranceContext value={entrance}>{children}</EntranceContext>;
}
