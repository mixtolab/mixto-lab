/**
 * En la app construida, lo que mandan en partes las pantallas de un espacio no trae ningún `<svg>`
 * escrito en el servidor: las muestras de color viajan como un componente de cliente, con sus datos
 * (ADR 0147). La prueba de `partes-tarde.test.tsx` muestra qué pasa cuando uno viaja y llega
 * tarde; esta, que el empaquetado de verdad no manda ninguno, tampoco por los íconos. Son las
 * pantallas que están bajo el límite de carga de `w/[slug]/loading.tsx`.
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
  "/settings/general",
  "/settings/members",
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
    // Lo que se lee es lo que se cree leer: los elementos del servidor tienen esta forma.
    expect(partes, ruta).toMatch(/\["\$","(div|section)"/);
    expect(partes.match(/\["\$","(svg|math)"/g), ruta).toBeNull();
    if (CON_MUESTRAS.includes(pantalla)) expect(partes, ruta).toContain('"ColorSwatch"');
  }
});
