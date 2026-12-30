/**
 * The content and structure walkthrough on a phone (task 18 of F2, ADR 0208): the text that does
 * not run what it brings, the section and the tabs with the keyboard and in the address. What it
 * does is in `contenido.ts`.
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
