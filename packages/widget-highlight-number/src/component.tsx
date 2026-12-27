import type { WidgetViewProps } from "@mixto/widgets";
import { BASE_MAIN_FIGURE, BaseFigure } from "@mixto/widgets-kit/figure";
import { firstValue, writers as makeWriters, slotIndex } from "@mixto/widgets-kit/numbers";
import { type ReactNode, useMemo } from "react";
import { readOptions } from "./options";

/**
 * El número destacado con texto, con la base del ADR 0198: la cifra principal y, debajo, en texto
 * de apoyo, lo que escribió quien arma la página, con sus saltos de renglón (como la venta neta de
 * la página de referencia de la base, con su frase debajo). Pegado arriba, al comienzo o al centro según la opción. El texto es
 * contenido de la página, no del producto: no pasa por las claves de idioma, como el título de la
 * celda. Los estados los dibuja el visor; todo número sale de la función de formato y todo color
 * del tema (ADR 0173 y 0209).
 */
export default function HighlightNumber({ data, format, options }: WidgetViewProps<ReactNode>) {
  const chosen = readOptions(options);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  const main = data.main;
  const value = firstValue(main, "value");
  const text = write.value(main.columns[slotIndex(main, "value")], chosen)(value);
  const centered = chosen.align === "center";

  return (
    <div
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${centered ? "items-center text-center" : ""}`}
    >
      <p className="m-0 min-w-0 max-w-full">
        <BaseFigure text={text} size={BASE_MAIN_FIGURE} />
      </p>
      {chosen.text === "" ? null : (
        <p className="m-0 mt-2 min-w-0 max-w-full whitespace-pre-line break-words text-body text-muted-foreground">
          {chosen.text}
        </p>
      )}
    </div>
  );
}
