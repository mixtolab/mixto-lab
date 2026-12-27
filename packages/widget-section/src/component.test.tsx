import type { WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SectionWidget from "./component";

const props: WidgetViewProps<ReactNode> = {
  id: "s",
  type: "section",
  options: {},
  data: null,
  locale: "es",
  format: {
    environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
    reasonText: (reason) => reason,
  },
  areas: { body: <p>hijos</p>, otra: <p>de otra área</p> },
};

describe("la sección", () => {
  it("dibuja lo que el visor puso en su área, y nada más", () => {
    const html = renderToStaticMarkup(<SectionWidget {...props} />);
    expect(html).toBe('<div class="flex min-w-0 flex-col"><p>hijos</p></div>');
  });

  it("sin hijos queda vacía", () => {
    const html = renderToStaticMarkup(<SectionWidget {...props} areas={{}} />);
    expect(html).toBe('<div class="flex min-w-0 flex-col"></div>');
  });
});
