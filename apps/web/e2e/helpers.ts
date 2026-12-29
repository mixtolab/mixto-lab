/**
 * Piezas comunes de los recorridos. Las personas, el espacio y las claves son inventados.
 * Las pantallas se buscan por su texto en español, el idioma con el que corre el navegador.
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

/** Código de moneda que se elige en el formulario. Es un dato de la prueba, no del producto. */
const MONEDA_ELEGIDA = "CLP";

export type Persona = typeof PROPIETARIO;

/**
 * Elige una opción en una lista de la app (un botón que abre la lista), como lo haría una persona:
 * abre la lista, toca la opción y espera que la lista se cierre.
 */
export async function elegirOpcion(campo: Locator, opcion: string): Promise<void> {
  await campo.click();
  const lista = campo.page().getByRole("listbox");
  await lista.getByRole("option", { name: opcion, exact: true }).click();
  await expect(lista).toBeHidden();
  await expect(campo).toContainText(opcion);
}

/** Llena el primer arranque con la persona propietaria y la clave que se diga, y lo envía. */
export async function enviarPrimerArranque(page: Page, clave = PROPIETARIO.clave): Promise<void> {
  await page.goto("/setup");
  await page.getByLabel("Tu nombre").fill(PROPIETARIO.nombre);
  await page.getByLabel("Correo").fill(PROPIETARIO.correo);
  await page.getByLabel("Contraseña", { exact: true }).fill(clave);
  await page.getByLabel("Repite la contraseña").fill(clave);
  await page.getByLabel("Nombre del espacio").fill(ESPACIO.nombre);
  await page.getByLabel("Moneda").selectOption(MONEDA_ELEGIDA);
  // La zona horaria y el inicio de semana se completan solos con lo del navegador.
  await expect(page.getByLabel("Zona horaria")).not.toHaveValue("");
  await page.getByRole("button", { name: "Crear y continuar" }).click();
}

/** Primer arranque hecho por la pantalla, como lo haría quien instala. Termina dentro del espacio. */
export async function completarPrimerArranque(page: Page): Promise<void> {
  await enviarPrimerArranque(page);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
}

/** Entra por la pantalla de entrada con correo y contraseña. */
export async function entrar(page: Page, persona: Persona): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Correo").fill(persona.correo);
  await page.getByLabel("Contraseña").fill(persona.clave);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

/** Sale desde el menú de la cuenta y espera la pantalla de entrada. */
export async function salir(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Menú de la cuenta" }).click();
  await page.getByRole("menuitem", { name: "Salir" }).click();
  await page.waitForURL("**/login**");
}

/** Crea una invitación desde Ajustes, Miembros, y devuelve el enlace que la pantalla muestra una vez. */
export async function invitar(page: Page, correo: string, rol: string): Promise<string> {
  await page.goto(`/w/${ESPACIO.direccion}/settings/members`);
  await page.getByLabel("Correo", { exact: true }).fill(correo);
  await page.getByLabel("Rol", { exact: true }).selectOption({ label: rol });
  await page.getByRole("button", { name: "Crear invitación" }).click();
  const enlace = page.getByLabel("Enlace de invitación");
  await expect(enlace).toBeVisible();
  return enlace.inputValue();
}

/** La persona invitada abre el enlace, crea su cuenta y entra. Usa la página que se le pasa. */
export async function aceptarInvitacion(
  page: Page,
  enlace: string,
  persona: Persona,
): Promise<void> {
  await page.goto(enlace);
  await page.getByLabel("Tu nombre").fill(persona.nombre);
  await page.getByLabel("Contraseña", { exact: true }).fill(persona.clave);
  await page.getByLabel("Repite la contraseña").fill(persona.clave);
  await page.getByRole("button", { name: "Aceptar y entrar" }).click();
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
}

/** Abre el enlace para cambiar la contraseña, elige una nueva y espera la pantalla de entrada. */
export async function elegirClaveNueva(page: Page, enlace: string, clave: string): Promise<void> {
  await page.goto(enlace);
  await expect(page.getByRole("heading", { name: "Elige una contraseña nueva" })).toBeVisible();
  await page.getByLabel("Contraseña nueva", { exact: true }).fill(clave);
  await page.getByLabel("Repite la contraseña nueva").fill(clave);
  await page.getByRole("button", { name: "Cambiar la contraseña" }).click();
  await page.waitForURL("**/login**");
  await expect(page.getByText("Tu contraseña cambió. Entra con la nueva.")).toBeVisible();
}

/** Un enlace de contraseña que ya se usó, venció o fue reemplazado muestra esta pantalla. */
export async function esperarEnlaceGastado(page: Page, enlace: string): Promise<void> {
  await page.goto(enlace);
  await expect(page.getByRole("heading", { name: "Este enlace ya no sirve" })).toBeVisible();
  await expect(page.getByLabel("Contraseña nueva", { exact: true })).toHaveCount(0);
}
