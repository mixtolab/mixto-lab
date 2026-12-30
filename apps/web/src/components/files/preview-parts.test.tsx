/**
 * What is offered when the chosen name already belongs to a loaded table (review of task 28, ADR
 * 0091), seen as server HTML: replace and choose another name, with the texts of each screen in
 * both languages. What happens on pressing them is covered by the walkthrough
 * `e2e/recurso-api.spec.ts`, and that the server does not replace without being told, by the tests
 * of `files.test.ts` and `resource-load.test.ts`.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { TableClashActions } from "./preview-parts";

describe("el choque con una tabla que ya existe", () => {
  it("ofrece reemplazarla o elegir otro nombre, con los textos de archivos y de recursos", () => {
    for (const messages of [es, en]) {
      for (const texts of [messages.files.preview, messages.resources.form]) {
        const html = renderToStaticMarkup(
          <TableClashActions
            replaceText={texts.replace}
            renameText={texts.rename}
            disabled={false}
            onReplace={() => {}}
            onRename={() => {}}
          />,
        );
        expect(html).toContain('data-testid="replace-table"');
        expect(html).toContain('data-testid="rename-table"');
        expect(html).toContain(texts.replace);
        expect(html).toContain(texts.rename);
      }
      // The notice says it was not replaced and what is lost if replaced.
      expect(messages.files.errors.table_exists).toBe(messages.resources.errors.table_exists);
    }
    expect(es.resources.errors.table_exists).toContain("no se reemplazó");
  });

  it("sin saber cuál es la tabla no ofrece reemplazarla: solo elegir otro nombre", () => {
    const html = renderToStaticMarkup(
      <TableClashActions
        replaceText={es.resources.form.replace}
        renameText={es.resources.form.rename}
        disabled={true}
        onReplace={null}
        onRename={() => {}}
      />,
    );
    expect(html).not.toContain('data-testid="replace-table"');
    expect(html).toContain('data-testid="rename-table"');
    expect(html).toContain("disabled");
  });
});
