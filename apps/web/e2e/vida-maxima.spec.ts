/**
 * The maximum life of a session in the real app (ADR 0112). A session that was opened 31 days ago
 * and used yesterday, which for the library is still valid six more days, opens neither an API
 * route nor a page: the app deletes it on reading it. Its age is changed by writing its times in
 * the database, with one day of margin (ADR 0092). The data is made up.
 */
import { session, user } from "@mixto/db";
import { eq, inArray } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, entrar, PROPIETARIO } from "./helpers";

const HORA = 60 * 60_000;
const DIA = 24 * HORA;
/** The factory maximum life: 720 hours. */
const VIDA_MAXIMA = 720 * HORA;
const RUTA = `/api/w/${ESPACIO.direccion}/connectors`;

test.beforeEach(async () => {
  await resetInstallation();
});

const delPropietario = (db: Parameters<Parameters<typeof withDatabase>[0]>[0]) =>
  db.select({ id: user.id }).from(user).where(eq(user.email, PROPIETARIO.correo));

/** The owner's sessions were opened 31 days ago and used yesterday. */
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

  // The API route no longer recognizes it, and the session is deleted.
  await envejecerSesiones();
  expect((await page.request.get(RUTA)).status()).toBe(401);
  expect(await sesionesDelPropietario()).toEqual([]);

  // Again, now through a page: the proxy and the page read it, and it leads to the sign-in screen.
  await entrar(page, PROPIETARIO);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  await envejecerSesiones();
  await page.goto(`/w/${ESPACIO.direccion}`);
  await expect(page).toHaveURL(/\/login/);
  expect(await sesionesDelPropietario()).toEqual([]);

  // Signing in again opens a session with the whole life.
  await entrar(page, PROPIETARIO);
  await page.waitForURL(`**/w/${ESPACIO.direccion}`);
  expect((await page.request.get(RUTA)).status()).toBe(200);
});
