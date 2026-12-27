import { describe, expect, it } from "vitest";
import { widget } from "./index";
import { readOptions } from "./options";

const schema = widget.versions[1]?.options;

const text = (value: string, more: Record<string, unknown> = {}) => ({
  kind: "text",
  text: value,
  ...more,
});
const value = (field: string) => ({ kind: "value", field: { kind: "field", field } });

describe("las opciones del texto", () => {
  it("la lectura del navegador da lo mismo que el esquema", () => {
    expect(schema).toBeDefined();
    const cases = [
      { blocks: [{ kind: "paragraph", content: [text("a")] }] },
      {
        blocks: [
          { kind: "heading", content: [text("T", { bold: true })] },
          { kind: "paragraph", content: [text("a", { italic: true }), value("ventas")] },
          { kind: "list", items: [[text("x")], [value("canal"), text("y")]] },
          { kind: "list", ordered: true, items: [[text("z")]] },
        ],
      },
    ];
    for (const given of cases) expect(readOptions(given)).toEqual(schema?.parse(given));
  });

  it("el esquema rechaza HTML, enlaces, imágenes y claves de más", () => {
    const bad = [
      { blocks: [{ kind: "html", html: "<b>x</b>" }] },
      { blocks: [{ kind: "markdown", text: "**x**" }] },
      {
        blocks: [
          {
            kind: "paragraph",
            content: [{ kind: "link", href: "javascript:alert(1)", text: "x" }],
          },
        ],
      },
      { blocks: [{ kind: "paragraph", content: [text("x", { href: "javascript:alert(1)" })] }] },
      { blocks: [{ kind: "paragraph", content: [text("x", { onclick: "alert(1)" })] }] },
      { blocks: [{ kind: "paragraph", style: "color:red", content: [text("x")] }] },
      { blocks: [{ kind: "image", src: "data:image/svg+xml,<svg onload=alert(1)>" }] },
      { blocks: [{ kind: "paragraph", content: [{ kind: "value", field: "ventas" }] }] },
      { blocks: [] },
      { blocks: [{ kind: "paragraph", content: [] }] },
      { blocks: [{ kind: "paragraph", content: [text("")] }] },
      { text: "<script>alert(1)</script>" },
    ];
    for (const given of bad)
      expect(schema?.safeParse(given).success, JSON.stringify(given)).toBe(false);
  });

  it("la lectura descarta lo que no conoce, sin interpretarlo", () => {
    expect(readOptions(null)).toEqual({ blocks: [] });
    expect(
      readOptions({
        blocks: [
          { kind: "html", html: "<b>x</b>" },
          {
            kind: "paragraph",
            content: [{ kind: "link", href: "x" }, text("queda", { href: "x" })],
          },
          { kind: "list", items: [[], [text("uno")]] },
        ],
      }),
    ).toEqual({
      blocks: [
        {
          kind: "paragraph",
          content: [{ kind: "text", text: "queda", bold: false, italic: false }],
        },
        {
          kind: "list",
          ordered: false,
          items: [[{ kind: "text", text: "uno", bold: false, italic: false }]],
        },
      ],
    });
  });
});
