/**
 * Lo que comparten el selector y la fecha propios (ADR 0292): el control del navegador sigue en la
 * página, escondido a la vista, y es el que guarda el valor. Así un formulario lo envía con su
 * nombre, `required`, `min` y `max` los revisa el navegador, y `onChange` llega igual que antes.
 * Lo que se ve es un botón que abre un cuadro propio; al elegir, se escribe el valor en el control
 * escondido y se le avisa como lo haría el navegador.
 */
import { type RefObject, useCallback, useEffect, useState } from "react";

/**
 * Escribe `value` en el control como lo haría quien lo usa, y avisa. El valor se pone con el
 * escritor del prototipo y no con `element.value = …`: React lleva la cuenta del último valor que
 * vio en cada campo, y solo así nota que cambió y llama a `onChange`.
 */
export function writeNative(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  const prototype =
    element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
  // Un `<select>` avisa con `change`; un campo, con `input` (y después `change`).
  if (!(element instanceof HTMLSelectElement)) {
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * El valor que se muestra: el de `value` si el control es controlado, y si no el que tiene el
 * control escondido. Sigue sus cambios, también cuando el formulario se vacía (`reset`, que React
 * hace solo al terminar una acción de formulario).
 */
export function useNativeValue(
  ref: RefObject<HTMLInputElement | HTMLSelectElement | null>,
  controlled: string | undefined,
  initial: string,
  /**
   * Lo que, si cambia, puede cambiar el valor del control sin que nadie elija: las opciones de un
   * `<select>`. Si la elegida ya no está, el navegador pasa a otra y aquí se vuelve a leer.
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
    // El valor real puede no ser el que se supuso al dibujar (un `<select>` sin `defaultValue`
    // elige su primera opción habilitada).
    read();
    element.addEventListener("change", read);
    const form = element.form;
    // `reset` avisa antes de vaciar: el valor nuevo se lee en la tarea siguiente. No es un plazo:
    // el navegador vacía el formulario en la misma tarea en que avisa, siempre antes de esa.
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
      // El controlado lo dice el que lo usa; el otro, el control escondido.
      setOwn(element.value);
    },
    [ref],
  );
  return [controlled ?? own, pick] as const;
}

/**
 * El control escondido no se alcanza con Tab, pero el navegador lo enfoca para señalar un campo
 * obligatorio vacío (después de avisar `invalid`), y el código también puede hacerlo. El foco pasa
 * siempre al botón que se ve, que es el que se usa: en el escondido, una flecha cambiaría el valor
 * sin que se vea dónde está el foco.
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
 * El nombre del cuadro que abre un botón: el mismo que el del botón (su `aria-label` o sus
 * etiquetas `<label>`), y no su texto, que es el valor elegido.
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
 * La clase del control escondido: no se ve ni se toca, pero sigue en su lugar (va justo antes de
 * su botón, sin ocupar espacio) y se puede enfocar desde el código, que es lo que el navegador
 * necesita para señalar un campo obligatorio vacío.
 */
export const hiddenNativeClass =
  "pointer-events-none absolute size-px appearance-none overflow-hidden opacity-0";
