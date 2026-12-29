import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";

/** El área de la sección: lo que va adentro ya lo dibujó el visor, con su grilla (ADR 0166). */
export const BODY = "body";

/**
 * The section: its title is the cell's and it draws no card of its own (ADR 0296); inside goes its
 * area. Reading and keyboard order are the document's: there is nothing of its own to focus.
 */
export default function SectionWidget({ areas }: WidgetViewProps<ReactNode>) {
  return <div className="flex min-w-0 flex-col">{areas[BODY] ?? null}</div>;
}
