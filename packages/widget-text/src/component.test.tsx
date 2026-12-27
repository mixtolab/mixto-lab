import type { WidgetResult, WidgetViewProps } from "@mixto/widgets";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import TextWidget from "./component";

/** Datos inventados: una fila, como la entrega la forma. */
const main: WidgetResult = {
  columns: [
    { name: "canal", type: "text", role: "dimension" },
    { name: "ventas", type: "decimal", role: "measure", format: "currency", decimals: 0 },
  ],
  rows: [["Tienda <b onmouseover=alert(1)>", "48200000"]],
  slots: { values: ["canal", "ventas"] },
  restRow: null,
  rowsBeforeLimit: 1,
  truncated: false,
};

function render(options: unknown, data: WidgetResult | null = main): string {
  const props: WidgetViewProps<ReactNode> = {
    id: "t",
    type: "text",
    options,
    data: data === null ? null : { main: data, extra: {} },
    locale: "en",
    format: {
      environment: { locale: "es", timeZone: "UTC", currency: "EUR", weekStart: 1 },
      reasonText: (reason) => `(${reason})`,
    },
    areas: {},
  };
  return renderToStaticMarkup(<TextWidget {...props} />);
}

const paragraph = (text: string, more: Record<string, unknown> = {}) => ({
  blocks: [{ kind: "paragraph", content: [{ kind: "text", text, ...more }] }],
});

/** Lo único que el texto puede dibujar: estas etiquetas, con estos atributos. */
const TAGS = new Set(["div", "p", "h3", "ul", "ol", "li", "span", "strong", "em"]);
const ATTRIBUTES = new Set(["class", "data-mx-text-value"]);

/** Las etiquetas y atributos que hay en el HTML dibujado. El texto escapado no cuenta. */
function elements(html: string): { tag: string; attributes: string[] }[] {
  return [...html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)].map(([, tag = "", rest = ""]) => ({
    tag: tag.toLowerCase(),
    attributes: [...rest.matchAll(/([^\s=]+)(?:="[^"]*")?/g)].map(([, name = ""]) =>
      name.toLowerCase(),
    ),
  }));
}

function expectOnlyText(html: string) {
  for (const { tag, attributes } of elements(html)) {
    expect(TAGS.has(tag), `etiqueta <${tag}> en ${html}`).toBe(true);
    for (const name of attributes) {
      expect(ATTRIBUTES.has(name), `atributo ${name} en ${html}`).toBe(true);
    }
  }
}

/** Intentos de meter código, como los escribiría alguien que puede editar la página. */
const ATTACKS = [
  "<script>alert(1)</script>",
  '<img src="x" onerror="alert(1)">',
  '<a href="javascript:alert(1)">abrir</a>',
  '<iframe src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="></iframe>',
  '<svg onload="alert(1)"><use href="#x"/></svg>',
  "<style>body{display:none}</style>",
  "[abrir](javascript:alert(1))",
  "![imagen](data:image/svg+xml,<svg onload=alert(1)>)",
  "**<b onmouseover=alert(1)>negrita</b>**",
  '<div style="background:url(javascript:alert(1))">',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: es el ataque, una plantilla escrita como texto
  "${alert(1)} {{constructor.constructor('alert(1)')()}}",
  "&lt;script&gt;alert(1)&lt;/script&gt;",
];

describe("el texto no ejecuta código incrustado", () => {
  it("cada ataque está una sola vez en la lista", () => {
    expect(new Set(ATTACKS).size).toBe(ATTACKS.length);
  });
  for (const attack of ATTACKS) {
    it(`dibuja como letras: ${attack}`, () => {
      for (const more of [{}, { bold: true }, { italic: true }, { bold: true, italic: true }]) {
        const html = render(paragraph(attack, more));
        expectOnlyText(html);
        // El texto llega entero: se ve, no se borra ni se corrige.
        expect(html).toContain(
          attack
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#x27;"),
        );
      }
    });
  }

  it("en títulos y listas tampoco", () => {
    for (const attack of ATTACKS) {
      const run = { kind: "text", text: attack };
      const html = render({
        blocks: [
          { kind: "heading", content: [run] },
          { kind: "list", items: [[run], [run]] },
          { kind: "list", ordered: true, items: [[run]] },
        ],
      });
      expectOnlyText(html);
    }
  });

  it("un valor de los datos con HTML se ve como letras", () => {
    const html = render({
      blocks: [
        {
          kind: "paragraph",
          content: [{ kind: "value", field: { kind: "field", field: "canal" } }],
        },
      ],
    });
    expectOnlyText(html);
    expect(html).toContain("Tienda &lt;b onmouseover=alert(1)&gt;");
  });

  it("un campo con HTML en el nombre no se busca ni se escribe", () => {
    const html = render({
      blocks: [
        {
          kind: "paragraph",
          content: [
            { kind: "value", field: { kind: "field", field: "<script>alert(1)</script>" } },
          ],
        },
      ],
    });
    expectOnlyText(html);
    expect(html).not.toContain("alert");
    expect(html).toContain("(missing)");
  });

  it("lo que no es un bloque conocido no se dibuja, ni sus atributos", () => {
    const html = render({
      blocks: [
        { kind: "html", html: "<script>alert(1)</script>" },
        { kind: "markdown", text: "[x](javascript:alert(1))" },
        { kind: "image", src: "javascript:alert(1)" },
        { kind: "paragraph", content: [{ kind: "link", href: "javascript:alert(1)", text: "x" }] },
        {
          kind: "paragraph",
          onclick: "alert(1)",
          style: "color:red",
          content: [
            { kind: "text", text: "queda", href: "javascript:alert(1)", onclick: "alert(1)" },
          ],
        },
        { kind: "list", items: [[{ kind: "text", text: "uno", src: "data:text/html,x" }]] },
      ],
    });
    expectOnlyText(html);
    expect(html).not.toContain("javascript");
    expect(html).not.toContain("alert");
    expect(html).not.toContain("color:red");
    expect(html).toContain("queda");
    expect(html).toContain("uno");
  });
});

describe("el texto", () => {
  it("escribe párrafos, títulos y listas, con negrita y cursiva", () => {
    const html = render({
      blocks: [
        { kind: "heading", content: [{ kind: "text", text: "Resumen" }] },
        {
          kind: "paragraph",
          content: [
            { kind: "text", text: "Fuerte", bold: true },
            { kind: "text", text: "Suave", italic: true },
          ],
        },
        { kind: "list", items: [[{ kind: "text", text: "a" }], [{ kind: "text", text: "b" }]] },
        { kind: "list", ordered: true, items: [[{ kind: "text", text: "c" }]] },
      ],
    });
    expect(html).toContain("<h3");
    expect(html).toMatch(/<strong[^>]*>Fuerte<\/strong>/);
    expect(html).toContain("<em>Suave</em>");
    expect(html).toMatch(/<ul[^>]*><li>.*a.*<\/li><li>.*b.*<\/li><\/ul>/);
    expect(html).toMatch(/<ol[^>]*><li>.*c.*<\/li><\/ol>/);
  });

  it("los valores salen de la primera fila, con la función de formato del espacio", () => {
    const html = render({
      blocks: [
        {
          kind: "paragraph",
          content: [
            { kind: "text", text: "Ventas: " },
            { kind: "value", field: { kind: "field", field: "ventas" } },
          ],
        },
      ],
    });
    // Moneda y separadores del espacio (es, EUR), no del idioma de la pantalla (en).
    expect(html).toMatch(/48\.200\.000\s€/);
  });

  it("sin datos o sin fila, el valor dice que falta", () => {
    const value = {
      blocks: [
        {
          kind: "paragraph",
          content: [{ kind: "value", field: { kind: "field", field: "ventas" } }],
        },
      ],
    };
    expect(render(value, null)).toContain("(missing)");
    expect(render(value, { ...main, rows: [] })).toContain("(missing)");
  });
});
