import { user } from "@mixto/db";
import type { BrowserContext } from "@playwright/test";
import type { FakeProvider } from "../src/server/auth/testing/fake-oidc-provider";
import { resetInstallation, withDatabase } from "./db";
import { FLOWS_DESKTOP } from "./env";
import { expect, test } from "./fixtures";
import { conGoogle, startFakeGoogle } from "./google";
import { ESPACIO, enviarEspacioInicial, PROPIETARIO, salir } from "./helpers";

/**
 * Signing in with Google from the desktop app (ADR 0383). Google does not let itself be opened inside
 * an app, so its window opens the person's browser, they choose the account there and the window gets
 * in by itself. Here the window is one context and the browser another one, with nothing in common:
 * what comes back to the browser opens no session there.
 */
test.use({ baseURL: FLOWS_DESKTOP.url, viewport: { width: 1100, height: 760 } });
test.describe.configure({ mode: "serial" });

const WITH_GOOGLE = "Continuar con Google";
let google: FakeProvider;
test.beforeAll(async () => {
  google = await startFakeGoogle();
});
test.afterAll(() => google.close());
test.beforeEach(async () => {
  await resetInstallation(FLOWS_DESKTOP);
  google.reset();
  google.signInAs({
    sub: "google-ana",
    email: PROPIETARIO.correo,
    emailVerified: true,
    name: PROPIETARIO.nombre,
  });
});

/** The window does not leave the app: what goes outside opens in the browser (`src-tauri`). */
async function opened(window: BrowserContext): Promise<() => Promise<string>> {
  const asked: string[] = [];
  await window.route("https://accounts.google.com/**", (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  return async () => {
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    return asked.pop() as string;
  };
}

test("the first account is created with Google in the browser, and the window goes on by itself", async ({
  page,
  context,
  browser,
}) => {
  const askedFor = await opened(context);
  const outside = await browser.newContext({ locale: "es-ES", baseURL: FLOWS_DESKTOP.url });
  await conGoogle(outside);
  const tab = await outside.newPage();

  await page.goto("/setup");
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await page.waitForURL("**/login/browser", { waitUntil: "commit" });
  await expect(page.getByText("Esperando a Google…")).toBeVisible();

  await tab.goto(await askedFor());
  await tab.waitForURL("**/login/browser/done");
  await expect(tab.getByRole("heading", { name: "Ya puedes volver a Mixto Lab" })).toBeVisible();

  await expect(page.getByRole("heading", { name: "Ponle nombre a tu espacio" })).toBeVisible();
  await expect(page.getByText(PROPIETARIO.correo)).toBeVisible();
  await enviarEspacioInicial(page);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  expect(
    await withDatabase((db) => db.select({ email: user.email }).from(user), FLOWS_DESKTOP),
  ).toEqual([{ email: PROPIETARIO.correo }]);

  // The browser that brought the answer did not get in.
  await tab.goto(`/w/${ESPACIO.direccion}`);
  await expect(tab).toHaveURL(/\/login/);

  // The next time, the same button and the same way.
  await salir(page);
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await tab.goto(await askedFor());
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  await outside.close();
});

test("leaving the browser halfway leaves the other ways in at hand", async ({ page, context }) => {
  await opened(context);
  await page.goto("/setup");
  await page.getByRole("button", { name: WITH_GOOGLE }).click();
  await page.waitForURL("**/login/browser", { waitUntil: "commit" });
  await page.getByRole("link", { name: "Entrar de otra forma" }).click();
  await expect(page.getByLabel("Contraseña", { exact: true })).toBeVisible();
});
