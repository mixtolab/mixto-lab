/** What the panel of a table says of its rows, as the server draws it. */
import { type DataModel, type DataModelTable, emptyDataModel } from "@mixto/core/data-model";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import es from "../../../messages/es.json";
import { TablePanel } from "./table-panel";

const ID = "00000000-0000-4000-8000-000000000001";
const nothing = () => {};
const column = (name: string, type: string, label: string | null = null) => ({ name, type, label });
const datasets = [
  {
    id: ID,
    name: "Beds",
    columns: [column("day", "date"), column("ward", "integer", "Ward"), column("bed", "text")],
  },
] as never;
const drawn = (table: DataModelTable) => {
  const model: DataModel = { ...emptyDataModel(), tables: { beds: table } };
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es}>
      <TablePanel
        name="beds"
        table={table}
        model={model}
        datasets={datasets}
        onChange={nothing}
        onRemove={nothing}
      />
    </NextIntlClientProvider>,
  );
};

describe("the panel of a table", () => {
  it("says every column that tells its rows apart, by what it is called, and offers the rest", () => {
    const html = drawn({
      kind: "snapshot",
      datasetId: ID,
      date: { column: "day", kind: "local", grain: "day" },
      key: ["ward"],
      gaps: "none",
    });
    expect(html).toContain(es.models.data.key);
    expect(html).toContain("Quitar Ward");
    expect(html).toContain(es.models.data.addKey);
    // Its date is not offered: within a date it is the same in all the rows.
    expect(html).toContain('<option value="bed">');
    expect(html).not.toContain('<option value="ward">');
    expect(html.split(es.models.data.addKey)[1]).not.toContain('<option value="day">');
  });

  it("does not say one that nobody chose", () => {
    const html = drawn({ kind: "rows", datasetId: ID });
    expect(html).toContain(es.models.data.noKey);
    expect(html).toContain(es.models.data.chooseKey);
  });
});
