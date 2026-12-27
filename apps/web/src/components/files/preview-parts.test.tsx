/**
 * Lo que se ofrece cuando el nombre elegido ya es de una tabla cargada (revisión de la tarea 28,
 * ADR 0091), visto como HTML del servidor: reemplazar y elegir otro nombre, con los textos de cada
 * pantalla en los dos idiomas. Lo que pasa al apretarlos lo cubre el recorrido
 * `e2e/recurso-api.spec.ts`, y que el servidor no reemplaza sin que se lo digan, las pruebas de
 * `files.test.ts` y `resource-load.test.ts`.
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
      // El aviso dice que no se reemplazó y qué se pierde si se reemplaza.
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
