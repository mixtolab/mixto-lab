/**
 * El recorrido de contenido y estructura en teléfono (tarea 18 de F2, ADR 0208): el texto que no
 * corre lo que trae, la sección y las pestañas con el teclado y en la dirección. Lo que hace está
 * en `contenido.ts`.
 */

import { recorrerContenido } from "./contenido";
import { resetInstallation } from "./db";
import { test } from "./fixtures";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("teléfono: el texto no corre lo que trae, y la sección y las pestañas se recorren con el teclado", async ({
  page,
  browser,
}) => {
  await recorrerContenido(page, browser, { width: 390, height: 844 });
});
