import { Icon, segmentClass, segmentedClass } from "@mixto/ui";
import { type KeyboardEvent, type ReactNode, useId } from "react";

/** Una opción de un grupo, ya escrita para la persona. */
export interface ChoiceItem {
  /** Distinta en el grupo: dice cuál se eligió. */
  readonly key: string;
  readonly label: string;
  readonly checked: boolean;
}

export interface ChoiceGroupProps {
  /** El nombre del grupo para quien lo lee: la etiqueta de la variable. */
  readonly legend: string;
  /** Si se muestra arriba; si no, queda solo para el lector de pantalla. */
  readonly showLegend: boolean;
  /** Varias a la vez (casillas) o una sola (botones de opción). */
  readonly multiple: boolean;
  /**
   * `segments`: juntas en una pieza, como en la muestra aprobada (ADR 0292). `list`: una por
   * renglón, como dentro del cuadro de un filtro. En `list` con una sola, cada opción es un botón:
   * las flechas recorren sin elegir, y Enter, Espacio o un clic eligen. Así quien usa el teclado
   * no elige (ni cierra el cuadro, ni pide datos) en cada paso.
   */
  readonly look: "segments" | "list";
  readonly items: readonly ChoiceItem[];
  readonly onPick: (key: string) => void;
  /** Lo que va entre la etiqueta y las opciones (la búsqueda de un selector). */
  readonly lead?: ReactNode;
  /** Lo que va debajo de las opciones (un aviso). */
  readonly after?: ReactNode;
}

/** Recorre los botones de una lista con las flechas, Inicio y Fin, sin elegir. */
function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
  const buttons = [
    ...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
      "button[data-choice]",
    ) ?? []),
  ];
  const at = buttons.indexOf(event.currentTarget);
  let next: number;
  switch (event.key) {
    case "ArrowDown":
      next = Math.min(at + 1, buttons.length - 1);
      break;
    case "ArrowUp":
      next = Math.max(at - 1, 0);
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = buttons.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  buttons[next]?.focus();
}

/**
 * Una fila de un menú de una sola opción: la elegida, en gris y con su visto bueno, como la pieza
 * flotante de la muestra (ADR 0292). Sin círculos: no es un formulario, es una lista para elegir.
 */
const PICK_ROW =
  "flex min-h-control w-full cursor-pointer items-center gap-2 rounded-theme px-2 text-left text-body text-foreground hover:bg-accent hover:text-accent-foreground aria-pressed:bg-accent aria-pressed:font-emphasis aria-pressed:text-accent-foreground max-md:min-h-touch";

const ROW =
  "relative flex min-h-control cursor-pointer items-center gap-2 rounded-theme px-2 text-body text-foreground hover:bg-accent hover:text-accent-foreground has-checked:font-emphasis max-md:min-h-touch";

/**
 * Un grupo de opciones con los controles del navegador: botones de opción o casillas, con sus
 * teclas de siempre (flechas, espacio) y su nombre para el lector de pantalla. El control queda
 * encima de la etiqueta, transparente: así el contorno de foco del tema lo dibuja alrededor de la
 * opción entera y no hay que escribir uno propio.
 *
 * En `segments` el nombre del grupo va a la izquierda, en la misma línea, para que el control
 * quepa en una fila de filtros.
 */
export function ChoiceGroup({
  legend,
  showLegend,
  multiple,
  look,
  items,
  onPick,
  lead,
  after,
}: ChoiceGroupProps) {
  const name = useId();
  const segments = look === "segments";
  const pickOne = look === "list" && !multiple;
  // Una sola parada de Tab para la lista: la elegida, o la primera si no hay. Así, al abrir, el foco
  // llega a la elegida, y Tab sale de la lista en vez de pasar por cada opción.
  const stop = items.find((item) => item.checked)?.key ?? items[0]?.key;
  const button = (item: ChoiceItem) => (
    <button
      key={item.key}
      type="button"
      data-choice=""
      tabIndex={item.key === stop ? 0 : -1}
      aria-pressed={item.checked}
      onClick={() => onPick(item.key)}
      onKeyDown={moveFocus}
      className={PICK_ROW}
    >
      <span className="min-w-0 flex-1 break-words">{item.label}</span>
      <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center">
        {item.checked ? <Icon name="check" /> : null}
      </span>
    </button>
  );
  const option = (item: ChoiceItem) => (
    <label
      key={item.key}
      className={
        segments ? `relative cursor-pointer ${segmentClass(item.checked, "default")}` : ROW
      }
    >
      {segments ? null : (
        <span
          aria-hidden="true"
          className={`inline-flex size-4 shrink-0 border-(length:--mx-border-thin) ${multiple ? "rounded-theme-small" : "rounded-pill"} ${item.checked ? "border-primary bg-primary" : "border-input-border bg-background"}`}
        />
      )}
      <span className="min-w-0 break-words">{item.label}</span>
      <input
        type={multiple ? "checkbox" : "radio"}
        name={name}
        checked={item.checked}
        onChange={() => onPick(item.key)}
        className="absolute inset-0 m-0 cursor-pointer appearance-none rounded-theme-small bg-transparent"
      />
    </label>
  );
  if (segments) {
    // La leyenda flota a la izquierda: así queda en la misma línea que las opciones y sigue siendo
    // el nombre del grupo para el lector de pantalla.
    return (
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend
          className={
            showLegend
              ? "float-left mr-2 flex h-control items-center p-0 text-support text-muted-foreground"
              : "sr-only"
          }
        >
          {legend}
        </legend>
        <div className={segmentedClass("default")}>{items.map(option)}</div>
        {after ? <div className="clear-left pt-1">{after}</div> : null}
      </fieldset>
    );
  }
  return (
    <fieldset className="m-0 flex min-h-0 min-w-0 flex-1 flex-col gap-2 border-0 p-0">
      <legend className={showLegend ? "p-0 text-caption text-muted-foreground" : "sr-only"}>
        {legend}
      </legend>
      {lead}
      {pickOne ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          {items.map(button)}
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          {items.map(option)}
        </div>
      )}
      {after}
    </fieldset>
  );
}
