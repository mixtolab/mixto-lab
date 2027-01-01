/** Where there is nothing to choose, it is said why and where it is solved (ADR 0358). */
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EditorModel, EditorModelField, EditorWidgetType } from "@/lib/page-editor/model";
import es from "../../../messages/es.json";
import {
  BringLink,
  DataLink,
  DataLinks,
  type DataLinksValue,
  NothingPublished,
} from "./data-links";
import { ModelFields } from "./model-fields";
import { WidgetFormulasPanel } from "./widget-formulas-panel";

const text = es.pages.dataLinks;
const able: DataLinksValue = {
  slug: "lab",
  pageId: "p1",
  canUse: true,
  canQuery: true,
  canConnect: true,
  onLeave: () => undefined,
  onBring: () => undefined,
  onAsk: () => undefined,
};
const drawn = (node: ReactNode, links: Partial<DataLinksValue> = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={es} timeZone="Etc/UTC">
      <DataLinks.Provider value={{ ...able, ...links }}>{node}</DataLinks.Provider>
    </NextIntlClientProvider>,
  );

const measure: EditorModelField = {
  name: "warmth",
  label: "Warmth",
  description: null,
  role: "measure",
  type: "decimal",
  levels: [],
  levelRequired: false,
  money: false,
};
const cut: EditorModelField = {
  ...measure,
  name: "zone",
  label: "Zone",
  role: "dimension",
  type: "text",
};
const model = (fields: EditorModelField[]): EditorModel => ({
  id: "m1",
  name: "Weather",
  fields,
  currencies: [],
});
const slot = (name: string, role: "dimension" | "measure") => ({
  name,
  label: { es: name, en: name },
  min: 1,
  max: 1,
  roles: [role],
  types: role === "measure" ? ["decimal"] : ["text", "date"],
});
const chart = {
  type: "bars",
  category: "charts",
  data: { slots: [slot("axis", "dimension"), slot("value", "measure")] },
} as unknown as EditorWidgetType;
const fieldsOf = (fields: EditorModelField[]) => (
  <ModelFields
    type={chart}
    choice={{ model: model(fields), picks: {}, levels: {}, currency: "" }}
    local={(one) => one.es}
    onChange={() => undefined}
  />
);

describe("without anything published", () => {
  it("offers only what whoever builds the page can do", () => {
    const all = drawn(<NothingPublished />);
    expect(all).toContain(text.nothing);
    // A table is brought right here; connecting a source is another screen.
    expect(all).toContain(`>${text.newDataset}</button>`);
    expect(all).toContain('href="/w/lab/connections/new"');
    const query = drawn(<NothingPublished />, { canConnect: false });
    expect(query).toContain(`>${text.newDataset}</button>`);
    expect(query).not.toContain("connections");
    // Whoever only builds pages is told whom to ask, not sent to a door that does not open.
    const none = drawn(<NothingPublished />, {
      canConnect: false,
      canQuery: false,
      canUse: false,
    });
    expect(none).toContain(text.nothingAsk);
    expect(none).not.toMatch(/href=|<button/);
  });
});

describe("whoever uses the data and does not change it (ADR 0393)", () => {
  const user = { canConnect: false, canQuery: false };

  it("asks for what is missing where others bring it", () => {
    const html = drawn(<NothingPublished />, user);
    expect(html).toContain(`${es.dataRequests.ask.data}</button>`);
    expect(html).not.toContain(text.newDataset);
    expect(drawn(<BringLink>Bring</BringLink>, { ...user, canUse: false })).toBe("");
  });

  it("goes in to look at a table and at a model, and not to write a measure in it", () => {
    const table = drawn(<DataLink to={{ kind: "dataset", id: "t1" }}>x</DataLink>, user);
    expect(table).toContain('href="/w/lab/datasets/t1"');
    const model = drawn(<DataLink to={{ kind: "model", id: "m1", place: null }}>x</DataLink>, user);
    expect(model).toContain('href="/w/lab/models/m1"');
    const writes = { kind: "model", id: "m1", place: { kind: "new-measure" } } as const;
    expect(drawn(<DataLink to={writes}>x</DataLink>, user)).toBe("");
  });

  it("asks for a change where others make it", () => {
    const html = drawn(fieldsOf([cut]), user);
    expect(html).toContain(`${es.dataRequests.ask.change}</button>`);
    expect(html).not.toContain("href=");
  });
});

describe("a model without what a slot takes", () => {
  it("says so in that slot, with the way to the part of the model where it is made", () => {
    const html = drawn(fieldsOf([measure]));
    expect(html).toContain(text.noCutsHere.replace("{name}", "Weather"));
    expect(html).toContain('href="/w/lab/models/m1"');
    expect(html).not.toContain(text.noMetricsHere.replace("{name}", "Weather"));
    expect(drawn(fieldsOf([cut]))).toContain('href="/w/lab/models/m1?open=new-measure"');
  });

  it("says nothing when there is what to choose", () => {
    const html = drawn(fieldsOf([measure, cut]));
    expect(html).not.toContain("/models/");
  });
});

describe("the formulas of a page over a model", () => {
  const panel = (document: Record<string, unknown>) =>
    drawn(
      <WidgetFormulasPanel
        document={document}
        datasets={[]}
        models={[model([measure])]}
        review={null}
        disabled={false}
        onApply={() => undefined}
      />,
    );

  it("are written in the model, and it leads there", () => {
    const html = panel({ models: { net: { id: "M1" } }, widgets: [] });
    expect(html).toContain(es.pages.formulas.inModel);
    expect(html).toContain('href="/w/lab/models/m1"');
  });

  it("without a model, it says that no widget reads data", () => {
    expect(panel({ widgets: [] })).toContain(es.pages.formulas.none);
    // An odd document, half written in the code, does not break the panel.
    expect(panel({ models: { net: null }, widgets: [] })).toContain(es.pages.formulas.none);
  });
});
