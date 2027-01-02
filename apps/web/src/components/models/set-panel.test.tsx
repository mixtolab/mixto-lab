/** What the panel of a set offers, as the server draws it (ADR 0430). */
import { type DataModel, emptyDataModel } from "@mixto/core/data-model";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import es from "../../../messages/es.json";
import { SetPanel } from "./set-panel";

const ID = "00000000-0000-4000-8000-000000000001";
const sum = (label: string) => ({
  label,
  table: "loans",
  value: { kind: "aggregate" as const, agg: "sum" as const, column: "days" },
});
const nothing = () => {};

describe("the panel of a set", () => {
  it("lists what can be chosen by what it is called, not as the document brings it", () => {
    // As the database gives it back: the shortest inner names first.
    const model: DataModel = {
      ...emptyDataModel(),
      tables: { loans: { datasetId: ID, kind: "rows", label: "Loans" } },
      dimensions: {
        zz: { table: "loans", column: "zz", label: "Zone" },
        when: { table: "loans", column: "when", label: "When", date: "day" } as never,
        reader: { table: "loans", column: "reader", label: "Age of who reads" },
      },
      measures: { ww: sum("Weeks"), days_out: sum("Days out") },
    };
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es}>
        <SetPanel
          name={null}
          model={model}
          datasets={[]}
          onClose={nothing}
          onSave={nothing}
          onRemove={nothing}
        />
      </NextIntlClientProvider>,
    );
    const options = [...html.matchAll(/<option[^>]*>([^<]+)</g)].map(([, text]) => text);
    expect(options).toEqual(["Loans · Age of who reads", "Loans · Zone", "Days out", "Weeks"]);
  });
});
