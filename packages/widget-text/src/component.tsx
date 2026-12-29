import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import { writers } from "@mixto/widgets-kit/numbers";
import { type ReactNode, useMemo } from "react";
import { readOptions, type TextLine } from "./options";

/**
 * The text: each block is a React element and each piece, a text node. Nothing is read as HTML or
 * as Markdown, and the component writes no attribute that comes from the options (ADR 0208): a
 * `<script>` or a `[x](javascript:…)` are seen as they are, as letters.
 */
export default function TextWidget({ data, format, options }: WidgetViewProps<ReactNode>) {
  const { blocks } = readOptions(options);
  const write = useMemo(() => writers(format), [format]);
  const main = data?.main ?? null;
  const shownValue = (field: string): string => {
    const index = main === null ? -1 : main.columns.findIndex((column) => column.name === field);
    return write.of(columnAt(main, index))(cellAt(main, index));
  };
  const line = (content: TextLine): ReactNode =>
    content.map((run, index) => {
      // Pieces and blocks have no identity of their own: their place is their key.
      const key = index;
      if (run.kind === "value") {
        return (
          <span key={key} data-mx-text-value="" className="font-strong">
            {shownValue(run.field.field)}
          </span>
        );
      }
      let node: ReactNode = run.text;
      if (run.italic) node = <em>{node}</em>;
      if (run.bold) node = <strong className="font-strong">{node}</strong>;
      return <span key={key}>{node}</span>;
    });
  return (
    <div className="flex min-w-0 flex-col gap-2 text-body text-card-foreground">
      {blocks.map((block, index) => {
        const key = index;
        if (block.kind === "heading") {
          return (
            <h3 key={key} className="m-0 text-body-large font-strong">
              {line(block.content)}
            </h3>
          );
        }
        if (block.kind === "list") {
          const items = block.items.map((item, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the elements have no identity of their own
            <li key={at}>{line(item)}</li>
          ));
          return block.ordered ? (
            <ol key={key} className="m-0 list-decimal ps-6">
              {items}
            </ol>
          ) : (
            <ul key={key} className="m-0 list-disc ps-6">
              {items}
            </ul>
          );
        }
        return (
          <p key={key} className="m-0">
            {line(block.content)}
          </p>
        );
      })}
    </div>
  );
}

const columnAt = (main: WidgetResult | null, index: number) =>
  main === null || index < 0 ? undefined : main.columns[index];

const cellAt = (main: WidgetResult | null, index: number): unknown =>
  main === null || index < 0 ? undefined : main.rows[0]?.[index];
