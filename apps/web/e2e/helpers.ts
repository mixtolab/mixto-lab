/**
 * Common pieces of the walkthroughs. The people, the workspace and the passwords are made up.
 * Screens are looked up by their text in Spanish, the language the browser runs with.
 */
import { expect, type Locator, type Page } from "@playwright/test";

export const PROPIETARIO = {
  nombre: "Ana Prueba",
  correo: "ana@ejemplo.test",
  clave: "clave-larga-inventada-1",
};

export const INVITADO = {
  nombre: "Beto Prueba",
  correo: "beto@ejemplo.test",
  clave: "otra-clave-inventada-22",
};

export const ESPACIO = { nombre: "Espacio de prueba", direccion: "espacio-de-prueba" };

/** Currency code chosen in the form. It is test data, not product data. */
const MONEDA_ELEGIDA = "CLP";

export type Persona = typeof PROPIETARIO;

/**
 * Chooses an option in a list of the app (a button that opens the list), as a person would: opens
 * the list, touches the option and waits for the list to close.
 */
export async function elegirOpcion(campo: Locator, opcion: string): Promise<void> {
  await campo.click();
  const lista = campo.page().getByRole("listbox");
  await lista.getByRole("option", { name: opcion, exact: true }).click();
  await expect(lista).toBeHidden();
  await expect(campo).toContainText(opcion);
}

/** Fills the account of the first start with the owner person and the password given, and submits it. */
export async function enviarCuentaInicial(page: Page, clave = PROPIETARIO.clave): Promise<void> {
  await page.goto("/setup");
  await page.getByLabel("Tu nombre").fill(PROPIETARIO.nombre);
  await page.getByLabel("Correo").fill(PROPIETARIO.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  await page.getByRole("button", { name: "Crear cuenta", exact: true }).click();
}

/** The second and last step of the first start: the workspace. */
export async function enviarEspacioInicial(page: Page): Promise<void> {
  await page.getByLabel("Nombre del espacio").fill(ESPACIO.nombre);
  await page.getByLabel("Moneda").selectOption(MONEDA_ELEGIDA);
  // The time zone and the week start are filled in on their own with the browser's.
  await expect(page.locator('[name="timezone"]')).not.toHaveValue("");
  await page.getByRole("button", { name: "Abrir mi espacio" }).click();
}

/**
 * First start done through the screen, as whoever installs would do it. Ends inside the workspace.
 */
export async function completarPrimerArranque(page: Page): Promise<void> {
  await enviarCuentaInicial(page);
  await enviarEspacioInicial(page);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
}

/** The home greets whoever signed in and says which workspace it is; the greeting goes by the hour. */
export async function enElInicio(page: Page, persona: Persona): Promise<void> {
  const nombre = persona.nombre.split(" ")[0] ?? persona.nombre;
  await expect(
    page.getByRole("heading", { level: 1, name: new RegExp(`^Buen[oa]s .+, ${nombre}$`) }),
  ).toBeVisible();
  await expect(page.getByText(ESPACIO.nombre).filter({ visible: true }).first()).toBeVisible();
}

/** Signs in through the sign-in screen with email and password. */
export async function entrar(page: Page, persona: Persona): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Correo").fill(persona.correo);
  await page.getByLabel("Contraseña").fill(persona.clave);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

/** Signs out from the account menu and waits for the sign-in screen. */
export async function salir(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  await page.getByRole("menuitem", { name: "Salir" }).click();
  await page.waitForURL("**/login**");
}

/**
 * Opens a section of Settings by its name, from whatever screen of a workspace, without reloading. On
 * a phone the sections are a list of their own, which the bar at the bottom opens.
 */
export async function abrirSeccion(page: Page, seccion: string): Promise<void> {
  const lista = page.getByRole("navigation", { name: "Secciones de ajustes" });
  await page
    .getByRole("link", { name: "Ajustes", exact: true })
    .filter({ visible: true })
    .last()
    .click();
  await lista.getByRole("link", { name: seccion }).click();
  await expect(page.getByRole("heading", { level: 2, name: seccion, exact: true })).toBeVisible();
}

/**
 * Chooses a color mode or a language from Settings as a person does, without reloading, and comes
 * back to the screen they were on.
 */
export async function elegirPreferencia(page: Page, opcion: string): Promise<void> {
  const antes = page.url();
  await abrirSeccion(page, "Idioma y apariencia");
  await expect(page).toHaveURL(/\/w\/[^/]+\/settings\/preferences$/);
  const guardado = page.waitForResponse((r) => r.request().method() === "POST");
  await page.getByRole("button", { name: opcion, exact: true }).click();
  await guardado;
  while (page.url() !== antes) await page.goBack();
}

/** Opens the row of a person in Settings, People, where what can be done with them is. */
export async function abrirPersona(page: Page, persona: Persona): Promise<void> {
  const boton = page.getByRole("button", { name: `Cambiar ${persona.nombre}`, exact: true });
  await boton.click();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: persona.correo })
      .getByRole("button", {
        name: `Cerrar ${persona.nombre}`,
        exact: true,
      }),
  ).toHaveAttribute("aria-expanded", "true");
}

/** Creates an invitation from Settings, People, and returns the link the screen shows once. */
export async function invitar(page: Page, correo: string, rol: string): Promise<string> {
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await page.getByLabel("Correo", { exact: true }).fill(correo);
  await page.getByLabel("Rol", { exact: true }).selectOption({ label: rol });
  await page.getByRole("button", { name: "Crear invitación" }).click();
  const enlace = page.getByLabel("Enlace de invitación");
  await expect(enlace).toBeVisible();
  return enlace.inputValue();
}

/**
 * The invited person opens the link, creates their account and gets in. Uses the page passed to it.
 */
export async function aceptarInvitacion(
  page: Page,
  enlace: string,
  persona: Persona,
): Promise<void> {
  await page.goto(enlace);
  await page.getByLabel("Tu nombre").fill(persona.nombre);
  await page.getByLabel("Contraseña", { exact: true }).fill(persona.clave);
  await page.getByRole("button", { name: "Aceptar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
}

/** Opens the link to change the password, chooses a new one and waits for the sign-in screen. */
export async function elegirClaveNueva(page: Page, enlace: string, clave: string): Promise<void> {
  await page.goto(enlace);
  await expect(page.getByRole("heading", { name: "Elige una contraseña nueva" })).toBeVisible();
  await page.getByLabel("Contraseña nueva", { exact: true }).fill(clave);
  await page.getByLabel("Repite la contraseña nueva").fill(clave);
  await page.getByRole("button", { name: "Cambiar la contraseña" }).click();
  await page.waitForURL("**/login**");
  await expect(page.getByText("Tu contraseña cambió. Entra con la nueva.")).toBeVisible();
}

/** A password link that was already used, expired or was replaced shows this screen. */
export async function esperarEnlaceGastado(page: Page, enlace: string): Promise<void> {
  await page.goto(enlace);
  await expect(page.getByRole("heading", { name: "Este enlace ya no sirve" })).toBeVisible();
  await expect(page.getByLabel("Contraseña nueva", { exact: true })).toHaveCount(0);
}
