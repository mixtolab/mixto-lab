/** What the line of a column says by which one its values go, as the server draws it (ADR 0462). */
import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import es from "../../../messages/es.json";
import { ColumnStrip } from "./model-strip";

const nothing = () => {};
const DAY = { name: "day", label: "Day", type: "text", hidden: false, missing: false } as const;
const PLACE = {
  name: "place",
  label: "Place",
  type: "integer",
  hidden: false,
  missing: false,
} as const;
const WHEN = { name: "when", label: "When", type: "date", hidden: false, missing: false } as const;

const drawn = (cut: object | null, column: typeof DAY | typeof WHEN = DAY) => {
  const model: DataModel = {
    ...emptyDataModel(),
    dimensions: cut === null ? {} : { one: { table: "visits", column: column.name, ...cut } },
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es}>
      <ColumnStrip
        table={{ name: "visits", title: "Visits" }}
        column={column}
        model={model}
        joinable={[]}
        beside={[DAY, PLACE, WHEN]}
        onEdit={nothing}
        onMeasure={nothing}
        onJoin={nothing}
      />
    </NextIntlClientProvider>,
  );
};

describe("by what the values of a column go", () => {
  it("is said of one that separates: itself, or another one by what it is called", () => {
    expect(drawn({})).toContain(es.models.map.goesByItself);
    const ordered = drawn({ orderBy: "place" });
    expect(ordered).toContain(es.models.map.goesBy);
    expect(ordered).toContain(">Place<");
    expect(ordered).not.toContain(es.models.map.goesByItself);
  });

  it("is not asked of one that does not separate, nor of a date", () => {
    expect(drawn(null)).not.toContain(es.models.map.goesBy);
    expect(drawn({ date: "local" }, WHEN)).not.toContain(es.models.map.goesBy);
  });
});
