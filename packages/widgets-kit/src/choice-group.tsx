import { type ReactNode, useId } from "react";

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
  /** `segments`: en una fila que se parte sola, como los chips de Tinta. `list`: una por renglón. */
  readonly look: "segments" | "list";
  readonly items: readonly ChoiceItem[];
  readonly onPick: (key: string) => void;
  /** Lo que va entre la etiqueta y las opciones (la búsqueda de un selector). */
  readonly lead?: ReactNode;
  /** Lo que va debajo de las opciones (un aviso). */
  readonly after?: ReactNode;
}

const SEGMENT =
  "relative inline-flex min-h-control cursor-pointer items-center rounded-pill border-(length:--mx-border-thin) bg-surface px-3 text-body text-surface-foreground hover:bg-accent hover:text-accent-foreground has-checked:border-primary has-checked:bg-primary has-checked:font-emphasis has-checked:text-primary-foreground max-md:min-h-touch";
const ROW =
  "relative flex min-h-control cursor-pointer items-center gap-2 rounded-theme px-2 text-body text-foreground hover:bg-accent hover:text-accent-foreground has-checked:font-emphasis max-md:min-h-touch";

/**
 * Un grupo de opciones con los controles del navegador: botones de opción o casillas, con sus
 * teclas de siempre (flechas, espacio) y su nombre para el lector de pantalla. El control queda
 * encima de la etiqueta, transparente: así el contorno de foco del tema lo dibuja alrededor de la
 * opción entera y no hay que escribir uno propio.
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
  return (
    <fieldset className="m-0 flex min-h-0 min-w-0 flex-1 flex-col gap-2 border-0 p-0">
      <legend className={showLegend ? "p-0 text-caption text-muted-foreground" : "sr-only"}>
        {legend}
      </legend>
      {lead}
      <div
        className={
          segments ? "flex flex-wrap gap-2" : "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto"
        }
      >
        {items.map((item) => (
          <label key={item.key} className={segments ? SEGMENT : ROW}>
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
              className={`absolute inset-0 m-0 cursor-pointer appearance-none bg-transparent ${segments ? "rounded-pill" : "rounded-theme"}`}
            />
          </label>
        ))}
      </div>
      {after}
    </fieldset>
  );
}
