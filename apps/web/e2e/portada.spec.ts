import { block, DATA, source, tableIn } from "./data-place";
import { resetInstallation } from "./db";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

/** A made-up source, only to have a connection to show. */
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

/** Each step of the home page, by its position: 1 connect, 2 query, 3 page. */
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

  // Empty workspace, whoever administers: the three steps are links and none is done.
  await page.goto(PORTADA);
  await expect(page.getByText("Este espacio todavía está vacío")).toHaveCount(0);
  await expect(paso(page, "connect").getByText("Hecho")).toHaveCount(0);
  await expect(paso(page, "page").getByRole("link", { name: "Crear una página" })).toBeVisible();

  // Whoever only views: no link they can use, and the line that says who does it.
  await paginaLectora.goto(PORTADA);
  await expect(paginaLectora.locator("ol").getByRole("link")).toHaveCount(0);
  await expect(paso(paginaLectora, "connect").getByText(SIN_ENLACE)).toBeVisible();
  await expect(paso(paginaLectora, "query").getByText(SIN_ENLACE)).toBeVisible();
  await expect(paso(paginaLectora, "page").getByText(SIN_ENLACE)).toBeVisible();

  // Whoever administers follows the first link to the new connection…
  await paso(page, "connect").getByRole("link", { name: "Conectar una fuente" }).click();
  await page.waitForURL(`**${PORTADA}/connections/new`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Elige a qué te conectas" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "No tienes permiso para ver esto" })).toHaveCount(
    0,
  );
  // …and the second to where a table is brought.
  await page.goto(PORTADA);
  await paso(page, "query").getByRole("link", { name: "Traer una tabla" }).click();
  await page.waitForURL(`**${PORTADA}/data/bring`);
  await expect(page.getByRole("heading", { level: 1, name: "Traer datos" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No tienes permiso para ver esto" })).toHaveCount(
    0,
  );

  // …and the third to the new page.
  await page.goto(PORTADA);
  await paso(page, "page").getByRole("link", { name: "Crear una página" }).click();
  await page.waitForURL(`**${PORTADA}/pages/new`);
  await expect(page.getByRole("heading", { name: "Nueva página" })).toBeVisible();

  // With a connection and a dataset, their steps say "Hecho" and their link leads to the list.
  const conexion = await conectarFuente(page.request, FUENTE, "Fuente de la portada");
  const creado = await page.request.post(`/api/w/${ESPACIO.direccion}/datasets`, {
    data: { connectionId: conexion, name: "Ventas de la portada" },
  });
  expect(creado.status()).toBe(201);
  // Each step is marked for its own: with a source and a dataset, the page one is still pending.
  await page.goto(PORTADA);
  await expect(paso(page, "query").getByText("Hecho")).toBeVisible();
  await expect(paso(page, "page").getByText("Hecho")).toHaveCount(0);
  await expect(paso(page, "page").getByRole("link", { name: "Crear una página" })).toBeVisible();
  await paso(page, "connect").getByRole("link", { name: "Ver las fuentes" }).click();
  await page.waitForURL(`**${DATA}`);
  await expect(source(page, "Fuente de la portada")).toBeVisible();
  await page.goto(PORTADA);
  await paso(page, "query").getByRole("link", { name: "Ver las tablas" }).click();
  await page.waitForURL(`**${DATA}`);
  await expect(tableIn(block(page), "Ventas de la portada")).toBeVisible();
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
  // With the first page the steps go away: the home shows the page and what is left to do.
  await page.goto(PORTADA);
  await expect(page.locator("li[data-step]")).toHaveCount(0);
  const paginas = page.getByRole("region", { name: "Tus páginas", exact: true });
  await expect(paginas.getByText("Borrador")).toBeVisible();
  // The page still has to be published: that is what is left to do, and its button opens it.
  const pendiente = page.getByRole("region", { name: "Por resolver", exact: true });
  await expect(pendiente.getByText("Termina Página de la portada")).toBeVisible();
  await expect(pendiente.getByRole("link", { name: "Seguir" })).toBeVisible();
  await paginas.getByRole("link", { name: "Ver todas" }).click();
  await page.waitForURL(`**${PORTADA}/pages`);
  await expect(page.getByRole("link", { name: "Página de la portada", exact: true })).toBeVisible();

  // Whoever views, with everything already created, is still without links and without "Hecho"
  // (cannot see what is counted).
  await paginaLectora.goto(PORTADA);
  await expect(paginaLectora.locator("ol").getByRole("link")).toHaveCount(0);
  await expect(paginaLectora.getByText("Hecho")).toHaveCount(0);
  await expect(paso(paginaLectora, "connect").getByText(SIN_ENLACE)).toBeVisible();
  await lectora.close();
});
