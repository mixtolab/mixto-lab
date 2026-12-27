/**
 * El visor de una página publicada, en escritorio (tarea 9 de F2, ADR 0166): cada widget en su
 * estado, el código de cada tipo solo cuando hace falta, la carga inicial medida y quién la ve.
 */

import es from "../messages/es.json" with { type: "json" };
import { LOCALE_COOKIE } from "../src/i18n/locales";
import { cookieName } from "../src/lib/cookie-names";
import { resetInstallation } from "./db";
import { expect, test } from "./fixtures";
import { anotarGuiones } from "./guiones";
import { ESPACIO, entrar, INVITADO } from "./helpers";
import {
  celda,
  comprimidos,
  comprobarEstados,
  crearPagina,
  entrarComoLector,
  fuenteDeDatosDePrueba,
  MARCA_MENU,
  MARCA_ROTA,
  MARCA_VALOR,
  PRESUPUESTO_BYTES,
  prepararDataset,
  textosDe,
  WIDGETS,
} from "./visor";

test.use({ viewport: { width: 1280, height: 720 } });

test.beforeEach(async () => {
  await resetInstallation();
});

test("cada widget muestra su estado, un widget roto no afecta a los demás y todo está en es y en", async ({
  page,
  context,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "prueba", WIDGETS);
  await fuenteDeDatosDePrueba(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/prueba`);
  await expect(page.getByRole("heading", { level: 1, name: "Ventas de prueba" })).toBeVisible();
  await comprobarEstados(page, await textosDe("es"));

  // Una sola petición, con todos los widgets que piden datos y ningún enlace.
  const pedidos = await page.evaluate(() => Reflect.get(window, "__pedidosDeDatos"));
  expect(pedidos).toHaveLength(1);
  expect(pedidos).toEqual([
    {
      protocol: 1,
      versionId: expect.any(String),
      variables: {},
      widgets: WIDGETS.filter((w) => "data" in w).map((w) => w.id),
    },
  ]);

  // En escritorio, los tres primeros van uno al lado del otro.
  const cajas = await Promise.all(
    ["Tiendas listas", "Widget roto", "Widget colgado"].map((t) => celda(page, t).boundingBox()),
  );
  const [primera, segunda, tercera] = cajas;
  expect(segunda?.y).toBe(primera?.y);
  expect(tercera?.y).toBe(primera?.y);
  expect(segunda?.x ?? 0).toBeGreaterThan((primera?.x ?? 0) + (primera?.width ?? 0) - 1);

  // «Intentar de nuevo» de un widget pide solo ese.
  await celda(page, "Widget con falla").getByRole("button").click();
  await expect
    .poll(async () => (await page.evaluate(() => Reflect.get(window, "__pedidosDeDatos"))).length)
    .toBe(2);
  expect(await page.evaluate(() => Reflect.get(window, "__pedidosDeDatos")[1].widgets)).toEqual([
    "falla",
  ]);
  // El resto sigue igual.
  await comprobarEstados(page, await textosDe("es"));

  await context.addCookies([
    { name: cookieName(LOCALE_COOKIE, false), value: "en", url: page.url() },
  ]);
  // Una navegación nueva y no `reload()`, por lo mismo que en el recorrido del teléfono.
  await page.goto(page.url());
  await comprobarEstados(page, await textosDe("en"));
});

test("sin la ruta de datos, cada widget con datos dice su error y los demás se dibujan", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "prueba", WIDGETS.slice(0, 2));
  // La ruta existe desde la tarea 8 (ADR 0183): aquí se corta en el navegador, como si no llegara.
  await page.route(/\/pages\/[0-9a-f-]+\/data$/, (route) => route.abort());
  await page.goto(`/w/${ESPACIO.direccion}/p/prueba`);
  const textos = await textosDe("es");
  await expect(celda(page, "Tiendas listas").getByRole("alert")).toBeVisible();
  await expect(celda(page, "Widget roto").getByRole("alert")).toContainText(textos.crashed);
});

test("un widget que se suspende para siempre, lanza en un efecto o dibuja sin fin no se lleva la página", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  const [listo, roto] = WIDGETS;
  if (!listo || !roto) throw new Error("faltan los widgets de la página de prueba");
  const caja = (x: number, y: number) => ({ x, y, w: 3, h: 3 });
  const rompe = (id: string, title: string, modo: string, x: number, fila: number) => ({
    ...roto,
    id,
    title,
    options: { modo },
    layout: { phone: caja(0, fila * 3), tablet: caja(x, 0), desktop: caja(x, 0) },
  });
  await crearPagina(page, dataset, "se-rompen", [
    { ...listo, layout: { phone: caja(0, 0), tablet: caja(0, 0), desktop: caja(0, 0) } },
    rompe("espera", "Widget en espera", "espera", 3, 1),
    rompe("efecto", "Widget que lanza en un efecto", "efecto", 6, 2),
    rompe("bucle", "Widget sin fin", "bucle", 9, 3),
  ]);
  await fuenteDeDatosDePrueba(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/se-rompen`);
  const textos = await textosDe("es");
  // Cada uno queda en su celda: el suspendido, cargando; el del efecto, con su error.
  await expect(celda(page, "Widget en espera").getByRole("status")).toContainText(textos.loading);
  const efecto = celda(page, "Widget que lanza en un efecto");
  await expect(efecto.getByRole("alert")).toContainText(textos.crashed);
  // El que vuelve a dibujarse desde un efecto no lo corta React: sigue en su celda sin desarmar la
  // página, que responde.
  await expect(celda(page, "Widget sin fin")).toBeVisible();
  // Y la página sigue entera: su título y el widget sano.
  await expect(page.getByRole("heading", { level: 1, name: "Ventas de prueba" })).toBeVisible();
  await expect(celda(page, "Tiendas listas").getByRole("cell", { name: "Norte" })).toBeVisible();
  await efecto.getByRole("button").click();
  await expect(efecto.getByRole("alert")).toContainText(textos.crashed);
});

test("el código de cada tipo se descarga solo cuando la página lo usa y al acercarse", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  const valor = WIDGETS[0];
  const roto = WIDGETS[1];
  if (!valor || !roto) throw new Error("faltan widgets");
  await crearPagina(page, dataset, "solo-filas", [valor]);
  const lejos = {
    ...roto,
    layout: {
      phone: { x: 0, y: 60, w: 12, h: 3 },
      tablet: { x: 0, y: 60, w: 12, h: 3 },
      desktop: { x: 0, y: 60, w: 12, h: 3 },
    },
  };
  await crearPagina(page, dataset, "con-lejano", [valor, lejos]);
  await fuenteDeDatosDePrueba(page);

  const guiones = anotarGuiones(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/solo-filas`);
  await expect(celda(page, "Tiendas listas").getByRole("cell", { name: "Norte" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const sinRoto = await guiones();
  expect(sinRoto.some((g) => g.texto.includes(MARCA_VALOR))).toBe(true);
  expect(sinRoto.filter((g) => g.texto.includes(MARCA_ROTA))).toEqual([]);

  const otros = anotarGuiones(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/con-lejano`);
  await expect(celda(page, "Tiendas listas").getByRole("cell", { name: "Norte" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect((await otros()).filter((g) => g.texto.includes(MARCA_ROTA))).toEqual([]);
  await expect(celda(page, "Widget roto").getByRole("status")).toBeAttached();
  await celda(page, "Widget roto").scrollIntoViewIfNeeded();
  await expect(celda(page, "Widget roto").getByRole("alert")).toBeVisible();
  expect((await otros()).some((g) => g.texto.includes(MARCA_ROTA))).toBe(true);
});

test("la carga inicial del visor pesa menos de 200 kB comprimidos y no trae ningún widget", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "prueba", WIDGETS);
  await fuenteDeDatosDePrueba(page);
  const guiones = anotarGuiones(page);
  const respuesta = await page.goto(`/w/${ESPACIO.direccion}/p/prueba`);
  const html = (await respuesta?.text()) ?? "";
  await expect(celda(page, "Tiendas listas").getByRole("cell", { name: "Norte" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const todos = await guiones();
  // Lo que la primera respuesta pide: sus `<script src>`. Ni un widget viaja ahí.
  const delHtml = new Set(
    [...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map(
      (m) => new URL(m[1] ?? "", page.url()).href,
    ),
  );
  const inicial = todos.filter((g) => delHtml.has(g.url));
  expect(inicial.length).toBeGreaterThan(3);
  expect(
    inicial.filter((g) => g.texto.includes(MARCA_VALOR) || g.texto.includes(MARCA_ROTA)),
  ).toEqual([]);
  // Todo lo que se descarga hasta que la página está dibujada, sin los trozos de widgets.
  const sinWidgets = todos.filter(
    (g) => !g.texto.includes(MARCA_VALOR) && !g.texto.includes(MARCA_ROTA),
  );
  const kb = (bytes: number) => (bytes / 1000).toFixed(1);
  console.log(
    `peso del visor: ${kb(comprimidos(inicial))} kB en los guiones del HTML (${inicial.length}); ` +
      `${kb(comprimidos(sinWidgets))} kB con todo lo que baja hasta dibujar, sin widgets (${sinWidgets.length})`,
  );
  expect(comprimidos(sinWidgets)).toBeLessThan(PRESUPUESTO_BYTES);
  // El menú de Radix del armazón no baja hasta que alguien lo usa.
  expect(todos.filter((g) => g.texto.includes(MARCA_MENU)).map((g) => g.url)).toEqual([]);
});

test("el menú de la cuenta baja al usarlo, se maneja con teclado y, si no llega, lo dice y deja recargar", async ({
  page,
}) => {
  const dataset = await prepararDataset(page);
  await crearPagina(page, dataset, "prueba", WIDGETS.slice(0, 1));
  await fuenteDeDatosDePrueba(page);
  const guiones = anotarGuiones(page);
  await page.goto(`/w/${ESPACIO.direccion}/p/prueba`);
  await expect(celda(page, "Tiendas listas").getByRole("cell", { name: "Norte" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect((await guiones()).filter((g) => g.texto.includes(MARCA_MENU))).toEqual([]);

  const boton = page.getByRole("button", { name: es.shell.userMenu });
  await boton.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
  await expect(menu.getByRole("menuitem", { name: es.auth.signOut })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(boton).toBeFocused();
  expect((await guiones()).some((g) => g.texto.includes(MARCA_MENU))).toBe(true);

  // Como una pestaña abierta antes de un despliegue: el trozo del menú ya no está.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
  await page.getByRole("button", { name: es.shell.switchWorkspace }).click();
  const aviso = page.getByRole("alert").filter({ hasText: es.shell.menuFailed });
  await expect(aviso).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.unroute(/\/_next\/static\/.*\.js/);
  await aviso.getByRole("button", { name: es.shell.reload }).click();
  await expect(aviso).toHaveCount(0);
  await page.getByRole("button", { name: es.shell.switchWorkspace }).click();
  await expect(page.getByRole("menu")).toBeVisible();
});

test("un lector ve la página publicada; sin publicar no existe para él, y fuera del espacio tampoco", async ({
  page,
  browser,
}) => {
  const dataset = await prepararDataset(page);
  const publicada = await crearPagina(page, dataset, "publicada", WIDGETS.slice(0, 1));
  const borrador = await crearPagina(page, dataset, "borrador", WIDGETS.slice(0, 1), false);
  const contexto = await browser.newContext({ locale: "es-ES" });
  const lector = await entrarComoLector(page, () => contexto.newPage());
  await fuenteDeDatosDePrueba(lector);

  await lector.goto(`/w/${ESPACIO.direccion}/p/${publicada.slug}`);
  await expect(lector.getByRole("heading", { level: 1, name: "Ventas de prueba" })).toBeVisible();
  // Una sin publicar y una que no existe se responden igual. El estado es 200: la respuesta ya se
  // está transmitiendo bajo `loading.tsx` cuando la página dice que no existe.
  const mirar = async (direccion: string) => {
    const respuesta = await lector.goto(`/w/${ESPACIO.direccion}/p/${direccion}`);
    await expect(lector.getByRole("heading", { name: es.states.notFoundTitle })).toBeVisible();
    const cuerpo = (await respuesta?.text()) ?? "";
    // Ni el título ni el nombre viajan: ni en el HTML, ni en la cabeza, ni en la carga de React.
    expect(cuerpo).not.toContain("Ventas de prueba");
    expect(cuerpo).not.toContain(`Página ${borrador.slug}`);
    await expect(lector.getByText("Ventas de prueba")).toHaveCount(0);
    return {
      estado: respuesta?.status(),
      titulo: await lector.title(),
      visto: await lector.locator("body").innerText(),
    };
  };
  expect(await mirar(borrador.slug)).toEqual(await mirar("no-existe"));

  // Quien edita la ve como lo que es: sin publicar.
  await page.goto(`/w/${ESPACIO.direccion}/p/${borrador.slug}`);
  await expect(page.getByRole("status").filter({ hasText: es.viewer.unpublished })).toBeVisible();

  // Sin sesión, a entrar; nada de la página.
  const afuera = await browser.newContext({ locale: "es-ES" });
  const anonimo = await afuera.newPage();
  await anonimo.goto(`/w/${ESPACIO.direccion}/p/${publicada.slug}`);
  await expect(anonimo).toHaveURL(/\/login/);

  // Quitada del espacio, la página deja de existir para esa persona, aunque vuelva a entrar.
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await page.getByRole("button", { name: "Quitar" }).click();
  await page.getByRole("button", { name: `Confirmar: quitar a ${INVITADO.nombre}` }).click();
  await expect(page.getByText(INVITADO.correo)).toHaveCount(0);
  await entrar(lector, INVITADO);
  await expect(lector).not.toHaveURL(/\/login/);
  const despues = await lector.goto(`/w/${ESPACIO.direccion}/p/${publicada.slug}`);
  expect(despues?.status()).toBe(404);
  await contexto.close();
  await afuera.close();
});
