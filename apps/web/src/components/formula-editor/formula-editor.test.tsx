/**
 * The formula editor seen as server HTML, in both languages: the help of the function where the cursor is (on
 * opening, at the end of the text) and the problem said with the place where it is. The suggestions and the
 * place of each thing in the text are tested by `lib/formula-editor/assist.test.ts`; handling it, the
 * verification in the app.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { FormulaEditor } from "./formula-editor";

const naming = { kind: "dataset", isMeasure: () => false } as const;

const render = (value: string, locale: "es" | "en" = "es", hidden: readonly string[] = []) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en}>
      <FormulaEditor
        label="Fórmula"
        value={value}
        onChange={() => {}}
        names={[{ insert: "[monto]", label: "Monto", kind: "column" }]}
        naming={naming}
        problemText={({ reason }) => `motivo ${reason}`}
        hiddenFunctions={hidden}
      />
    </NextIntlClientProvider>,
  );

describe("el editor de fórmulas", () => {
  it("explica la función que se está escribiendo y marca la parte en que va", () => {
    const html = render("ROUND(SUM([monto]), ");
    expect(html).toContain(es.formulaEditor.fn.round.use);
    expect(html).toContain("<strong>decimales</strong>");
    expect(html).toContain(es.formulaEditor.fn.round.example);
    const english = render("ROUND(SUM([monto]), ", "en");
    expect(english).toContain(en.formulaEditor.fn.round.use);
    expect(english).toContain("<strong>decimals</strong>");
  });

  it("dice el problema con el texto donde está", () => {
    const html = render("SUM([monto]) +* 2");
    expect(html).toContain("Cerca de «*»: motivo syntax");
  });

  it("sin problema, dice que se entiende; vacío, todavía nada que decir", () => {
    expect(render("")).not.toContain("motivo");
    expect(render("")).not.toContain(es.formulaEditor.fine);
    expect(render("SUM([monto])")).not.toContain("motivo");
    expect(render("SUM([monto])")).toContain(es.formulaEditor.fine);
    expect(render("SUM([monto]) +* 2")).not.toContain(es.formulaEditor.fine);
  });

  it("lista las funciones por familia, sin las que no van ahí", () => {
    const all = render("");
    expect(all).toContain(">COMPARED<");
    expect(all).toContain(es.formulaEditor.families.summary);
    const without = render("", "es", ["compared", "change"]);
    expect(without).not.toContain(">COMPARED<");
    expect(without).not.toContain(">CHANGE<");
    expect(without).toContain(">TOTAL<");
  });
});
