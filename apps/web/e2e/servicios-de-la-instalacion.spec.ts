import { resetInstallation } from "./db";
import { ADMIN_DATABASE_URL, FLOWS_WITH_MAIL } from "./env";
import { expect, type Page, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO } from "./helpers";

/**
 * A connection does not reach the services of the installation itself (ADR 0121): with private
 * networks open, which is the factory setting, whoever creates a connection to the app database or
 * to the app itself sees the rejection at the first step of the test, with its reason. Another
 * target on the same machine still passes that step.
 *
 * It runs against the installation with email, which opens no service of the installation
 * (`CONNECTOR_INSTALLATION_ALLOW` empty): the whole protection. The accounts and passwords are made
 * up and none gets used.
 */
test.use({ baseURL: FLOWS_WITH_MAIL.url });

const SERVIDOR = new URL(ADMIN_DATABASE_URL);
/** The server and port of the app database, as its `DATABASE_URL` says them. */
const BASE_DE_LA_APP = { servidor: SERVIDOR.hostname, puerto: SERVIDOR.port || "5432" };
const CLAVE = "clave-inventada-de-servicios-5204";
const API = `/api/w/${ESPACIO.direccion}`;
const NUEVA_POSTGRES = `/w/${ESPACIO.direccion}/connections/new?connector=postgres`;

test.beforeEach(async () => {
  await resetInstallation(FLOWS_WITH_MAIL);
});

async function probar(page: Page, servidor: string, puerto: string) {
  await page.goto(NUEVA_POSTGRES);
  await page.getByLabel("Nombre de la conexión").fill("Hacia la instalación");
  await page.getByLabel("Servidor", { exact: true }).fill(servidor);
  await page.getByLabel("Puerto", { exact: true }).fill(puerto);
  await page.getByLabel("Base de datos", { exact: true }).fill(FLOWS_WITH_MAIL.databaseName);
  await page.getByLabel("Usuario", { exact: true }).fill("cuenta_inventada");
  await page.getByLabel("Contraseña", { exact: true }).fill(CLAVE);
  await page.getByText("Opciones avanzadas").click();
  await page.getByLabel("Cifrado de la conexión").selectOption({ label: "No cifrar" });
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toBeVisible();
  return prueba;
}

/**
 * The first step fails with "the data is not valid" and the source message says which service it is.
 */
async function esperarRechazo(page: Page, servidor: string, puerto: string, servicio: string) {
  const prueba = await probar(page, servidor, puerto);
  await expect(prueba).toHaveAttribute("data-ok", "false");
  const resolver = prueba.locator("[data-step=resolve]");
  await expect(resolver).toHaveAttribute("data-status", "failed");
  await expect(resolver.getByText("Los datos de la conexión no sirven")).toBeVisible();
  await resolver.getByText("Mensaje de la fuente").click();
  await expect(resolver.locator("pre")).toContainText(servicio);
  // No step after the first got to run.
  await expect(prueba.locator("[data-status=failed]")).toHaveCount(1);
  expect(await prueba.textContent()).not.toContain(CLAVE);
}

test("una conexión hacia la base de la app se rechaza en el primer paso, por nombre y por dirección", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  // By the name the app opens it with.
  await esperarRechazo(
    page,
    BASE_DE_LA_APP.servidor,
    BASE_DE_LA_APP.puerto,
    "this installation's database",
  );
  // By an address of this machine, even if the app names it another way.
  await esperarRechazo(page, "127.0.0.1", BASE_DE_LA_APP.puerto, "this installation's database");
});

test("una conexión guardada hacia la base de la app se rechaza al probarla", async ({ page }) => {
  await completarPrimerArranque(page);
  // Saving does not go out to the network: the gateway looks at the target each time the connection
  // is used.
  const creada = await page.request.post(`${API}/connections`, {
    data: {
      name: "Guardada hacia la instalación",
      connectorId: "postgres",
      config: {
        host: BASE_DE_LA_APP.servidor,
        port: Number(BASE_DE_LA_APP.puerto),
        database: FLOWS_WITH_MAIL.databaseName,
        user: "cuenta_inventada",
        password: CLAVE,
        sslMode: "disable",
      },
    },
  });
  expect(creada.status()).toBe(201);
  const { connection } = (await creada.json()) as { connection: { id: string } };
  const probada = await page.request.post(`${API}/connections/${connection.id}/test`);
  expect(probada.status()).toBe(200);
  const { report } = (await probada.json()) as {
    report: {
      ok: boolean;
      steps: { step: string; status: string; error?: { sourceMessage?: string } }[];
    };
  };
  expect(report.ok).toBe(false);
  expect(report.steps[0]).toMatchObject({ step: "resolve", status: "failed" });
  expect(report.steps[0]?.error?.sourceMessage).toContain("this installation's database");
  expect(JSON.stringify(report)).not.toContain(CLAVE);
});

test("una conexión hacia la propia app se rechaza en el primer paso", async ({ page }) => {
  await completarPrimerArranque(page);
  await esperarRechazo(page, "localhost", String(FLOWS_WITH_MAIL.port), "this installation's app");
});

test("otro destino de esta máquina sigue pasando el primer paso", async ({ page }) => {
  await completarPrimerArranque(page);
  // A port where nobody listens: the gateway lets it through and the connection fails afterwards.
  const prueba = await probar(page, BASE_DE_LA_APP.servidor, "1");
  await expect(prueba).toHaveAttribute("data-ok", "false");
  await expect(prueba.locator("[data-step=resolve]")).toHaveAttribute("data-status", "passed");
  await expect(prueba.getByText("No se pudo llegar a la fuente.")).toBeVisible();
});
