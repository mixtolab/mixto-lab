import { resetInstallation, withDatabase } from "./db";
import { expect, test } from "./fixtures";
import { completarPrimerArranque, ESPACIO, enviarPrimerArranque, PROPIETARIO } from "./helpers";

test.beforeEach(async () => {
  await resetInstallation();
});

test("primer arranque: crea propietario y espacio, y después el registro queda cerrado", async ({
  page,
}) => {
  // With the database empty, signing in or opening a workspace leads to the first start.
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole("heading", { name: "Primer arranque" })).toBeVisible();

  // A password made with the name of whoever installs is not accepted, and the screen says why. Nobody is
  // left created.
  await enviarPrimerArranque(page, "AnaPrueba-2026!");
  await expect(page.getByText("Se arma casi solo con tu correo, tu nombre")).toBeVisible();
  await expect(page).toHaveURL(/\/setup$/);
  expect(
    await withDatabase(async (db) => (await db.$client.query(`select 1 from "user"`)).rowCount),
  ).toBe(0);

  await completarPrimerArranque(page);
  await expect(
    page.getByRole("heading", { name: `Te damos la bienvenida a ${ESPACIO.nombre}` }),
  ).toBeVisible();

  // The owner is left, with their workspace and the factory theme.
  const filas = await withDatabase(async (db) => {
    const r = await db.$client.query(
      `select m.role, u.email, w.slug,
              (select count(*)::int from theme t where t.workspace_id = w.id and t.is_default) as temas
         from member m join "user" u on u.id = m.user_id join workspace w on w.id = m.workspace_id`,
    );
    return r.rows;
  });
  expect(filas).toEqual([
    { role: "owner", email: PROPIETARIO.correo, slug: ESPACIO.direccion, temas: 1 },
  ]);

  // Registration is left closed: the screen no longer exists.
  const respuesta = await page.goto("/setup");
  expect(respuesta?.status()).toBe(404);
});
