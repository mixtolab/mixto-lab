import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";

/** El área de la sección: lo que va adentro ya lo dibujó el visor, con su grilla (ADR 0166). */
export const BODY = "body";

/**
 * La sección: su título y su marco son los de la celda; adentro va su área. El orden de lectura y
 * del teclado es el del documento: no hay nada propio que enfocar.
 */
export default function SectionWidget({ areas }: WidgetViewProps<ReactNode>) {
  return <div className="flex min-w-0 flex-col">{areas[BODY] ?? null}</div>;
}
