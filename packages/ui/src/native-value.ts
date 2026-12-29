/**
 * What our own picker and date share (ADR 0292): the browser control stays on the page, visually
 * hidden, and is the one that keeps the value. That way a form sends it with its name, `required`,
 * `min` and `max` are checked by the browser, and `onChange` arrives the same as before. What is
 * seen is a button that opens our own box; on choosing, the value is written into the hidden
 * control and it is notified as the browser would.
 */
import { type RefObject, useCallback, useEffect, useState } from "react";

/**
 * Writes `value` into the control as whoever uses it would, and notifies. The value is set with the
 * prototype setter and not with `element.value = …`: React keeps track of the last value it saw in
 * each field, and only this way notices it changed and calls `onChange`.
 */
export function writeNative(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  const prototype =
    element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  // A `<select>` notifies with `change`; a field, with `input` (and then `change`).
  if (!(element instanceof HTMLSelectElement)) {
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * The value shown: that of `value` if the control is controlled, and if not the one the hidden
 * control has. It follows its changes, also when the form is emptied (`reset`, which React does by
 * itself on finishing a form action).
 */
export function useNativeValue(
  ref: RefObject<HTMLInputElement | HTMLSelectElement | null>,
  controlled: string | undefined,
  initial: string,
  /**
   * What, if it changes, can change the control's value without anyone choosing: the options of a
   * `<select>`. If the chosen one is no longer there, the browser moves to another and here it is
   * read again.
   */
  watch?: unknown,
): readonly [string, (value: string) => void] {
  const [own, setOwn] = useState(initial);
  const read = useCallback(() => {
    if (ref.current) setOwn(ref.current.value);
  }, [ref]);

  useEffect(() => {
    if (watch !== undefined) read();
  }, [read, watch]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // The real value may not be the one assumed on drawing (a `<select>` without `defaultValue`
    // chooses its first enabled option).
    read();
    element.addEventListener("change", read);
    const form = element.form;
    // `reset` notifies before emptying: the new value is read in the next task. It is not a
    // deadline: the browser empties the form in the same task in which it notifies, always before
    // that one.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const onReset = () => {
      pending = setTimeout(read, 0);
    };
    form?.addEventListener("reset", onReset);
    return () => {
      element.removeEventListener("change", read);
      form?.removeEventListener("reset", onReset);
      if (pending !== undefined) clearTimeout(pending);
    };
  }, [ref, read]);

  const pick = useCallback(
    (value: string) => {
      const element = ref.current;
      if (!element) return;
      writeNative(element, value);
      // The controlled one is said by whoever uses it; the other, by the hidden control.
      setOwn(element.value);
    },
    [ref],
  );
  return [controlled ?? own, pick] as const;
}

/**
 * The hidden control is not reached with Tab, but the browser focuses it to point out an empty
 * required field (after notifying `invalid`), and code can do it too. Focus always moves to the
 * visible button, which is the one used: in the hidden one, an arrow would change the value without
 * seeing where focus is.
 */
export function useFocusOnButton(
  ref: RefObject<HTMLInputElement | HTMLSelectElement | null>,
  target: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const toTarget = () => target.current?.focus();
    element.addEventListener("focus", toTarget);
    return () => element.removeEventListener("focus", toTarget);
  }, [ref, target]);
}

/**
 * The name of the box a button opens: the same as that of the button (its `aria-label` or its
 * `<label>` tags), and not its text, which is the chosen value.
 */
export function popupName(
  button: HTMLButtonElement | null,
  ariaLabel?: string,
): string | undefined {
  if (ariaLabel) return ariaLabel;
  const labels = button?.labels ? [...button.labels] : [];
  const text = labels
    .map((label) => label.textContent?.trim() ?? "")
    .filter((part) => part !== "")
    .join(" ");
  return text === "" ? undefined : text;
}

/**
 * The class of the hidden control: it is neither seen nor touched, but stays in its place (it goes
 * right before its button, taking no space) and can be focused from code, which is what the browser
 * needs to point out an empty required field.
 */
export const hiddenNativeClass =
  "pointer-events-none absolute size-px appearance-none overflow-hidden opacity-0";
