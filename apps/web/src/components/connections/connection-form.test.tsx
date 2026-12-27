/**
 * El formulario de una conexión, visto como HTML del servidor: cómo se dibuja cada secreto. Lo
 * que pasa al escribir, cargar un archivo, probar, crear y editar lo cubre el recorrido
 * `e2e/secreto-multilinea.spec.ts`.
 */
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FormDefinition, FormField } from "@/lib/connector-form";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { ConnectionForm, type SavedConnection } from "./connection-form";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));

const field = (over: Partial<FormField> & Pick<FormField, "key" | "kind">): FormField => ({
  label: over.key,
  required: false,
  advanced: false,
  multiline: false,
  options: [],
  ...over,
});

// Un conector inventado, con un secreto de cada clase y un texto de varias líneas que no es secreto.
const DEFINITION: FormDefinition = {
  connectorId: "inventado",
  name: "Fuente inventada",
  fields: [
    field({ key: "host", kind: "text", label: "Servidor", required: true }),
    field({ key: "notes", kind: "text", label: "Notas", multiline: true }),
    field({ key: "password", kind: "secret", label: "Contraseña", required: true }),
    field({
      key: "privateKey",
      kind: "secret",
      label: "Llave privada",
      multiline: true,
      maxLength: 8000,
    }),
  ],
};

// Inventada: no abre nada.
const KEY_LINES = [
  "-----BEGIN LLAVE INVENTADA-----",
  "bGxhdmUtaW52ZW50YWRhLXNvbG8tcGFyYS1wcnVlYmFzLTAx",
  "bGxhdmUtaW52ZW50YWRhLXNvbG8tcGFyYS1wcnVlYmFzLTAy",
  "-----END LLAVE INVENTADA-----",
];
const KEY = KEY_LINES.join("\n");

function render(saved?: SavedConnection, locale: "es" | "en" = "es") {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === "es" ? es : en} timeZone="Etc/UTC">
      <ConnectionForm
        slug="espacio"
        definition={DEFINITION}
        nameMaxLength={100}
        {...(saved ? { saved } : {})}
      />
    </NextIntlClientProvider>,
  );
}

/** La etiqueta (con sus atributos) del elemento que tiene ese `id`. */
function tagWithId(html: string, id: string): string {
  const match = new RegExp(`<([a-z]+)\\b[^>]*\\bid="${id}"[^>]*>`).exec(html);
  return match?.[0] ?? "";
}

describe("secretos en el formulario de una conexión", () => {
  it("un secreto de varias líneas no se dibuja como un cuadro de texto a la vista", () => {
    const html = render();
    // El único cuadro de texto es el de las notas, que no son secretas.
    expect(html.match(/<textarea\b/g)).toHaveLength(1);
    expect(tagWithId(html, "field-notes")).toMatch(/^<textarea\b/);
    // El campo de la llave dice qué tiene, sin mostrarlo, y se abre solo a pedido.
    expect(tagWithId(html, "field-privateKey")).toMatch(/^<output\b/);
    expect(html).toContain("Nada escrito.");
    expect(html).toContain("Cargar desde un archivo");
    // Cada botón dice de qué campo es, para un lector de pantalla.
    expect(html).toMatch(
      /<button[^>]*aria-expanded="false"[^>]*>Mostrar y escribir<span class="sr-only"> \(Llave privada\)<\/span><\/button>/,
    );
  });

  it("un secreto de una línea sigue tapado como contraseña", () => {
    expect(tagWithId(render(), "field-password")).toMatch(/\btype="password"/);
  });

  it("ningún control de un secreto lleva nombre: el navegador no lo manda por su cuenta", () => {
    // Antes de que cargue el código de la página, el navegador enviaría el formulario él mismo,
    // con cada campo que tenga nombre en la dirección.
    const html = render();
    expect(tagWithId(html, "field-host")).toMatch(/\bname="host"/);
    expect(tagWithId(html, "field-password")).not.toMatch(/\bname=/);
    expect(html).not.toMatch(/\bname="(password|privateKey)"/);
  });

  it("al editar, el secreto guardado no vuelve: el campo dice que hay uno y parte vacío", () => {
    const saved: SavedConnection = {
      id: "c1",
      name: "Ventas",
      // Aunque el servidor mandara un secreto por error, el formulario no lo dibuja.
      config: {
        host: "fuente.ejemplo.test",
        password: "clave-que-no-debe-volver",
        privateKey: KEY,
      },
      storedSecrets: ["password", "privateKey"],
      problem: null,
    };
    const html = render(saved);
    for (const line of KEY_LINES) expect(html).not.toContain(line);
    expect(html).not.toContain("clave-que-no-debe-volver");
    expect(html.split("Hay un valor guardado. Déjalo vacío para conservarlo.")).toHaveLength(3);
    expect(tagWithId(html, "field-privateKey")).toMatch(/^<output\b/);
    // La llave es optativa: se puede pedir quitar la guardada.
    expect(html).toContain("Quitar el valor guardado");
  });

  it("los textos del secreto de varias líneas están en los dos idiomas", () => {
    const html = render(undefined, "en");
    expect(html).toContain("Nothing entered.");
    expect(html).toContain("Load from a file");
    expect(html).toContain("Show and type");
  });
});
