"use client";

import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * The `ref` of a text field that carries its own `value`, so that what was typed before the code of the
 * page arrived is not lost. React takes the form over without touching what it finds in it, but it does
 * not tell the state: the next drawing puts back the `value` from before. This hands it over, once, in the
 * same step in which React takes the field.
 */
export function useTypedBefore(take: (typed: string) => void): RefObject<HTMLInputElement | null> {
  const field = useRef<HTMLInputElement>(null);
  const first = useRef(take);
  useLayoutEffect(() => {
    if (field.current) first.current(field.current.value);
  }, []);
  return field;
}
