import {
  type FakeProvider,
  startFakeOidcProvider,
} from "../src/server/auth/testing/fake-oidc-provider";
import { resetInstallation } from "./db";
import {
  FLOWS,
  FLOWS_OIDC_AUTHORIZATION_HOST,
  FLOWS_OIDC_CLIENT_ID,
  FLOWS_OIDC_CLIENT_SECRET,
  FLOWS_OIDC_PORT,
} from "./env";
import { expect, test } from "./fixtures";
import { abrirSeccion, completarPrimerArranque, ESPACIO, PROPIETARIO, salir } from "./helpers";

/**
 * Any provider with OpenID Connect, put by the owner from the app in an installation with nothing in
 * its variables (ADR 0383). Its address is written by a person, so the app reaches it through the
 * guarded network of the connections: that is the path no other walk goes through.
 */
let provider: FakeProvider;
test.beforeAll(async () => {
  provider = await startFakeOidcProvider({
    port: FLOWS_OIDC_PORT,
    clientId: FLOWS_OIDC_CLIENT_ID,
    clientSecret: FLOWS_OIDC_CLIENT_SECRET,
    authorizationHost: FLOWS_OIDC_AUTHORIZATION_HOST,
  });
});
test.afterAll(async () => {
  await provider.close();
});
test.beforeEach(async () => {
  await resetInstallation();
});

test("the owner puts the provider of the company with a name of its own, and enters with it", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await abrirSeccion(page, "Inicio de sesión");
  await page.getByRole("button", { name: "Agregar Otro proveedor" }).click();
  await expect(page.getByText(`${FLOWS.url}/api/auth/oidc/callback/other`)).toBeVisible();
  // By its button: the list of sections also names the providers that are on.
  const row = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: "Editar Cuenta Sol" }) });
  const write = async (address: string) => {
    await page.getByLabel("Nombre para el botón").fill("Cuenta Sol");
    await page.getByLabel("Dirección del proveedor").fill(address);
    await page.getByLabel("ID de cliente").fill(FLOWS_OIDC_CLIENT_ID);
    await page.getByLabel("Secreto", { exact: true }).fill(FLOWS_OIDC_CLIENT_SECRET);
    await page.getByRole("button", { name: "Probar y activar" }).click();
  };

  // The services of the installation are never reached, whoever writes the address.
  await write(FLOWS.url);
  await expect(page.getByText("No pudimos hablar con el proveedor.")).toBeVisible();
  await write(provider.issuer);
  await expect(row.getByText("Activo")).toBeVisible();

  await salir(page);
  provider.signInAs({
    sub: "sol-ana",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
  });
  const enter = page.getByRole("button", { name: "Continuar con Cuenta Sol" });
  await enter.click();
  await page.getByLabel("Contraseña de tu cuenta").fill(PROPIETARIO.clave);
  await page.getByRole("button", { name: "Enlazar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  await salir(page);
  await enter.click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
});
