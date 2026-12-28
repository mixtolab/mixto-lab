import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

/** Una fuente inventada, solo para tener una conexión que mostrar. */
const FUENTE = { nombre: "recorrido_portada", clave: "clave-inventada-de-portada-4417" };
const PORTADA = `/w/${ESPACIO.direccion}`;
const SIN_ENLACE = "Esto lo hace quien administra este espacio.";

test.beforeAll(async () => {
  await crearFuente(FUENTE, { ventas: "select 1 as total" });
});

test.afterAll(async () => {
  await borrarFuente(FUENTE);
});

test.beforeEach(async () => {
  await resetInstallation();
});

/** Cada paso de la portada, por su posición: 1 conectar, 2 consultar, 3 página. */
const paso = (page: Page, clave: "connect" | "query" | "page") =>
  page.locator(`li[data-step="${clave}"]`);

test("portada: los pasos que ya existen llevan a su pantalla, según el permiso y lo ya hecho", async ({
  page,
  browser,
}) => {
  await completarPrimerArranque(page);
  const enlace = await invitar(page, INVITADO.correo, "Lector");
  const lectora = await browser.newContext({ locale: "es-ES" });
  const paginaLectora = await lectora.newPage();
  await aceptarInvitacion(paginaLectora, enlace, INVITADO);

  // Espacio vacío, quien administra: los tres pasos son enlaces y ninguno está hecho.
  await page.goto(PORTADA);
  await expect(page.getByText("Este espacio todavía está vacío")).toHaveCount(0);
  await expect(paso(page, "connect").getByText("Hecho")).toHaveCount(0);
  await expect(paso(page, "page").getByRole("link", { name: "Crear una página" })).toBeVisible();

  // Quien solo lee: ningún enlace que pueda usar, y la línea que dice quién lo hace.
  await paginaLectora.goto(PORTADA);
  await expect(paginaLectora.locator("ol").getByRole("link")).toHaveCount(0);
  await expect(paso(paginaLectora, "connect").getByText(SIN_ENLACE)).toBeVisible();
  await expect(paso(paginaLectora, "query").getByText(SIN_ENLACE)).toBeVisible();
  await expect(paso(paginaLectora, "page").getByText(SIN_ENLACE)).toBeVisible();

  // Quien administra sigue el primer enlace hasta la conexión nueva…
  await paso(page, "connect").getByRole("link", { name: "Conectar una fuente" }).click();
  await page.waitForURL(`**${PORTADA}/connections/new`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Elige a qué te conectas" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "No tienes permiso para ver esto" })).toHaveCount(
    0,
  );
  // …y el segundo hasta el dataset nuevo.
  await page.goto(PORTADA);
  await paso(page, "query").getByRole("link", { name: "Crear un dataset" }).click();
  await page.waitForURL(`**${PORTADA}/datasets/new`);
  await expect(page.getByRole("heading", { level: 1, name: "Nuevo dataset" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No tienes permiso para ver esto" })).toHaveCount(
    0,
  );

  // …y el tercero hasta la página nueva.
  await page.goto(PORTADA);
  await paso(page, "page").getByRole("link", { name: "Crear una página" }).click();
  await page.waitForURL(`**${PORTADA}/pages/new`);
  await expect(page.getByRole("heading", { name: "Nueva página" })).toBeVisible();

  // Con una conexión, un dataset y una página, los pasos dicen "Hecho" y su enlace lleva a la lista.
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente de la portada");
  const creado = await page.request.post(`/api/w/${ESPACIO.direccion}/datasets`, {
    data: { connectionId: conexion, name: "Ventas de la portada" },
  });
  expect(creado.status()).toBe(201);
  // Cada paso se marca por lo suyo: con una fuente y un dataset, el de la página sigue pendiente.
  await page.goto(PORTADA);
  await expect(paso(page, "query").getByText("Hecho")).toBeVisible();
  await expect(paso(page, "page").getByText("Hecho")).toHaveCount(0);
  await expect(paso(page, "page").getByRole("link", { name: "Crear una página" })).toBeVisible();
  const pagina = await page.request.post(`/api/w/${ESPACIO.direccion}/pages`, {
    data: {
      name: "Página de la portada",
      slug: "portada",
      document: {
        schemaVersion: 1,
        title: "Página de la portada",
        datasets: {},
        variables: {},
        widgets: [],
      },
    },
  });
  expect(pagina.status()).toBe(201);
  await page.goto(PORTADA);
  await expect(paso(page, "connect").getByText("Hecho")).toBeVisible();
  await expect(paso(page, "query").getByText("Hecho")).toBeVisible();
  await expect(paso(page, "page").getByText("Hecho")).toBeVisible();
  await paso(page, "connect").getByRole("link", { name: "Ver las conexiones" }).click();
  await page.waitForURL(`**${PORTADA}/connections`);
  await expect(page.getByText("Fuente de la portada")).toBeVisible();
  await page.goto(PORTADA);
  await paso(page, "query").getByRole("link", { name: "Ver los datasets" }).click();
  await page.waitForURL(`**${PORTADA}/datasets`);
  await expect(page.getByText("Ventas de la portada")).toBeVisible();
  await page.goto(PORTADA);
  await paso(page, "page").getByRole("link", { name: "Ver las páginas" }).click();
  await page.waitForURL(`**${PORTADA}/pages`);
  await expect(page.getByRole("link", { name: "Página de la portada", exact: true })).toBeVisible();

  // Quien lee, con todo ya creado, sigue sin enlaces y sin "Hecho" (no puede ver lo que se cuenta).
  await paginaLectora.goto(PORTADA);
  await expect(paginaLectora.locator("ol").getByRole("link")).toHaveCount(0);
  await expect(paginaLectora.getByText("Hecho")).toHaveCount(0);
  await expect(paso(paginaLectora, "connect").getByText(SIN_ENLACE)).toBeVisible();
  await lectora.close();
});
