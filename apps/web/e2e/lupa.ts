import type { Locator } from "@playwright/test";
import { expect } from "./fixtures";

/**
 * La lupa de un buscador cae dentro de su campo y a media altura, esté el buscador en una fila o
 * en una columna. Se mide en pantalla: las clases solas no dicen dónde queda.
 */
export async function lupaDentroDelCampo(campo: Locator): Promise<void> {
  const [caja, lupa] = await Promise.all([
    campo.boundingBox(),
    campo.locator("xpath=preceding-sibling::*[local-name()='svg']").boundingBox(),
  ]);
  if (!caja || !lupa) throw new Error("el buscador o su lupa no están a la vista");
  expect(lupa.x, "la lupa parte dentro del campo").toBeGreaterThanOrEqual(caja.x);
  expect(lupa.x + lupa.width, "la lupa termina dentro del campo").toBeLessThanOrEqual(
    caja.x + caja.width,
  );
  expect(
    Math.abs(lupa.y + lupa.height / 2 - (caja.y + caja.height / 2)),
    "la lupa queda a media altura del campo",
  ).toBeLessThanOrEqual(1);
}
