/**
 * The field of a multi-line secret, seen as server HTML: with a written value, the screen says how
 * many lines it has and nothing more.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { lineCount, SecretArea } from "./secret-area";

// Made up: it opens nothing.
const LINES = [
  "-----BEGIN LLAVE INVENTADA-----",
  "bGxhdmUtaW52ZW50YWRhLXNvbG8tcGFyYS1wcnVlYmFzLTAx",
  "bGxhdmUtaW52ZW50YWRhLXNvbG8tcGFyYS1wcnVlYmFzLTAy",
  "-----END LLAVE INVENTADA-----",
];

function render(value: string, locale: "es" | "en" = "es", disabled = false) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      <SecretArea
        id="field-llave"
        label="Llave"
        value={value}
        onChange={() => undefined}
        disabled={disabled}
        maxLength={10_000}
        describedBy="field-llave-hint"
        invalid={false}
      />
    </NextIntlClientProvider>,
  );
}

describe("secreto de varias líneas", () => {
  it("con un valor escrito no lo muestra en ninguna parte: solo cuántas líneas tiene", () => {
    const html = render(`${LINES.join("\n")}\n`);
    for (const line of LINES) expect(html).not.toContain(line);
    expect(html).not.toContain("<textarea");
    expect(html).toMatch(
      /<output id="field-llave" aria-describedby="field-llave-hint"[^>]*>Escrito y oculto \(4 líneas\)\.<\/output>/,
    );
    // What was written can be erased without seeing it.
    expect(html).toContain("Borrar lo escrito");
    expect(render("una", "en")).toContain("Entered and hidden (1 line).");
  });

  it("vacío lo dice, y no ofrece borrar nada", () => {
    const html = render("");
    expect(html).toContain(">Nada escrito.</output>");
    expect(html).not.toContain("Borrar lo escrito");
  });

  it("el archivo se elige con un botón; su control no se ve ni lleva nombre", () => {
    const html = render("");
    expect(html).toMatch(/<input type="file" hidden=""\/>/);
    expect(html).toMatch(/<button type="button"[^>]*>Cargar desde un archivo<span/);
  });

  it("cada botón dice de qué campo es, para un lector de pantalla", () => {
    const html = render("x");
    expect(html.split('<span class="sr-only"> (Llave)</span></button>')).toHaveLength(4);
  });

  it("deshabilitado, ningún botón responde", () => {
    const html = render("x", "es", true);
    expect(html.match(/<button type="button" disabled=""/g)).toHaveLength(3);
  });

  it("cuenta las líneas sin el salto final de un archivo, con cualquier fin de línea", () => {
    expect(lineCount("")).toBe(0);
    expect(lineCount("a")).toBe(1);
    expect(lineCount("a\n")).toBe(1);
    expect(lineCount("a\r\nb\r\n")).toBe(2);
    expect(lineCount("a\rb\nc")).toBe(3);
    expect(lineCount("\n")).toBe(1);
  });
});
