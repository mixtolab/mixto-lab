/**
 * In the built app, what the screens of a workspace send in parts brings no `<svg>` written on the
 * server: the color samples travel as a client component, with their data (ADR 0147). The test in
 * `partes-tarde.test.tsx` shows what happens when one travels and arrives late; this one, that the
 * real bundling sends none, not for the icons either. They are the screens that are under the
 * loading boundary of `w/[slug]/loading.tsx`.
 */
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

const CON_MUESTRAS = ["/settings/appearance", "/settings/appearance/catalog"];
const SIN_MUESTRAS = [
  "",
  "/connections",
  "/datasets",
  "/settings",
  "/settings/account",
  "/settings/preferences",
  "/settings/sessions",
  "/settings/general",
  "/settings/members",
  "/settings/sign-in",
  "/settings/audit",
];

test("las pantallas del espacio no mandan en partes ningún dibujo escrito en el servidor", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  for (const pantalla of [...CON_MUESTRAS, ...SIN_MUESTRAS]) {
    const ruta = `/w/${ESPACIO.direccion}${pantalla}`;
    const respuesta = await page.request.get(ruta, { headers: { RSC: "1" } });
    expect(respuesta.status(), ruta).toBe(200);
    expect(respuesta.headers()["content-type"], ruta).toContain("text/x-component");
    const partes = await respuesta.text();
    // What is read is what one believes one reads: the server elements have this shape.
    expect(partes, ruta).toMatch(/\["\$","(div|section)"/);
    expect(partes.match(/\["\$","(svg|math)"/g), ruta).toBeNull();
    if (CON_MUESTRAS.includes(pantalla)) expect(partes, ruta).toContain('"ColorSwatch"');
  }
});
