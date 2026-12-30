"use client";

import { type ComponentProps, useEffect, useLayoutEffect, useRef } from "react";

/**
 * A list inside a form that is sent with a React action. When the action ends React resets the form, and
 * a list goes back to the option it was first drawn with, or to the first one, whatever its `value` says:
 * the screen shows something nobody chose, and sending it again stores it. This one goes back to its
 * `value`.
 */
export function KeptSelect({
  value,
  ...rest
}: Omit<ComponentProps<"select">, "ref" | "value" | "defaultValue"> & { value: string | number }) {
  const select = useRef<HTMLSelectElement>(null);
  const chosen = useRef(value);
  // In the same step as the drawing: the reset comes right before it.
  useLayoutEffect(() => {
    chosen.current = value;
  }, [value]);
  useEffect(() => {
    const form = select.current?.form;
    // The notice comes before the browser empties the form.
    const keep = () =>
      queueMicrotask(() => {
        if (select.current) select.current.value = String(chosen.current);
      });
    form?.addEventListener("reset", keep);
    return () => form?.removeEventListener("reset", keep);
  }, []);
  return <select ref={select} value={value} {...rest} />;
}
