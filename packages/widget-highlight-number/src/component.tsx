import type { WidgetViewProps } from "@mixto/widgets";
import { countUp } from "@mixto/widgets-kit/entrance";
import { BASE_MAIN_FIGURE, BaseFigure } from "@mixto/widgets-kit/figure";
import { firstValue, writers as makeWriters, slotIndex } from "@mixto/widgets-kit/numbers";
import { type ReactNode, useMemo } from "react";
import { readOptions } from "./options";

/**
 * The highlighted number with text, with the base of ADR 0198: the main figure and, below, in supporting
 * text, what whoever builds the page wrote, with its line breaks (like the net sales of the base's reference
 * page, with its sentence below). Stuck to the top, at the start or at the center according to the option.
 * The text is content of the page, not of the product: it does not go through the language keys, like the
 * cell title. States are drawn by the viewer; every number comes from the format function and every color
 * from the theme (ADR 0173 and 0209).
 */
export default function HighlightNumber({ data, format, options }: WidgetViewProps<ReactNode>) {
  const chosen = readOptions(options);
  const write = useMemo(() => makeWriters(format), [format]);
  if (!data) return null;
  const main = data.main;
  const value = firstValue(main, "value");
  const writeValue = write.value(main.columns[slotIndex(main, "value")], chosen);
  const centered = chosen.align === "center";

  return (
    <div
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${centered ? "items-center text-center" : ""}`}
    >
      <p className="m-0 min-w-0 max-w-full">
        <BaseFigure
          text={writeValue(value)}
          size={BASE_MAIN_FIGURE}
          count={countUp(value, writeValue)}
        />
      </p>
      {chosen.text === "" ? null : (
        <p className="m-0 mt-2 min-w-0 max-w-full whitespace-pre-line break-words text-body text-muted-foreground">
          {chosen.text}
        </p>
      )}
    </div>
  );
}
