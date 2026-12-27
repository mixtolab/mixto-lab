/**
 * La vida máxima de una sesión en la app de verdad (ADR 0112). Una sesión que se abrió hace
 * 31 días y se usó ayer, que para la librería sigue vigente seis días más, no abre una ruta de API
 * ni una página: la app la borra al leerla. Su edad se cambia escribiendo sus horas en la base,
 * con un día de margen (ADR 0092). Los datos son inventados.
 */
import { session, user } from "@mixto/db";
import { eq, inArray } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, entrar, PROPIETARIO } from "./helpers";

const HORA = 60 * 60_000;
const DIA = 24 * HORA;
/** La vida máxima de fábrica: 720 horas. */
const VIDA_MAXIMA = 720 * HORA;
const RUTA = `/api/w/${ESPACIO.direccion}/connectors`;

test.beforeEach(async () => {
  await resetInstallation();
});

const delPropietario = (db: Parameters<Parameters<typeof withDatabase>[0]>[0]) =>
  db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));

/** Las sesiones del propietario se abrieron hace 31 días y se usaron ayer. */
async function envejecerSesiones(): Promise<void> {
  await withDatabase(async (db) => {
    const ahora = Date.now();
    await db
      .update(session)
      .set({
        createdAt: new Date(ahora - VIDA_MAXIMA - DIA),
        updatedAt: new Date(ahora - DIA),
        expiresAt: new Date(ahora + 6 * DIA),
      })
      .where(inArray(session.userId, delPropietario(db)));
  });
}

const sesionesDelPropietario = () =>
  withDatabase((db) =>
    db
      .select({ id: session.id })
      .from(session)
      .where(inArray(session.userId, delPropietario(db))),
  );

test("vida máxima: una sesión abierta hace 31 días y usada ayer no abre una ruta de API ni una página", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  expect((await page.request.get(RUTA)).status()).toBe(200);

  // La ruta de API ya no la reconoce, y la sesión se borra.
  await envejecerSesiones();
  expect((await page.request.get(RUTA)).status()).toBe(401);
  expect(await sesionesDelPropietario()).toEqual([]);

  // Otra vez, ahora por una página: el proxy y la página la leen, y lleva a la pantalla de entrada.
  await entrar(page, PROPIETARIO);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  await envejecerSesiones();
  await page.goto(`/w/${ESPACIO.direccion}`);
  await expect(page).toHaveURL(/\/login/);
  expect(await sesionesDelPropietario()).toEqual([]);

  // Entrar de nuevo abre una sesión con la vida entera.
  await entrar(page, PROPIETARIO);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  expect((await page.request.get(RUTA)).status()).toBe(200);
});
