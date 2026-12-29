import { closeDatabase, createDatabase } from "@mixto/db";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { ADMIN_DATABASE_URL } from "./env";
import { expect, type Page, test } from "./fixtures";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

/**
 * The target of the test connection is the Postgres these walkthroughs use. None of this belongs to
 * the product: the form comes only from the connector manifest.
 *
 * The database is one of this file's own, created empty before and dropped after: the connection test
 * looks at all the tables of the database (can it read any?), and in the shared database remain the
 * sources other walkthroughs created and this account cannot read. With its own database, what the
 * test sees depends only on this file, not on the order of the walkthroughs (round 12 of task 15 of
 * F2).
 */
const SERVIDOR = new URL(ADMIN_DATABASE_URL);
const FUENTE = {
  servidor: SERVIDOR.hostname,
  puerto: SERVIDOR.port || "5432",
  base: "recorrido_conexiones",
  // An account that only reads, with a password that looks like no other data of the test.
  usuario: "recorrido_lectora",
  clave: "clave-inventada-de-lectura-7391",
};
// An account that can also write to the test database.
const EDITORA = { usuario: "recorrido_editora", clave: "clave-inventada-de-escritura-5124" };
// One that reaches the server files: with one like that there is no querying (ADR 0234).
const ADMINISTRADORA = { usuario: "recorrido_admin", clave: "clave-inventada-de-servidor-8812" };

async function enElServidor(run: (db: ReturnType<typeof createDatabase>) => Promise<void>) {
  const db = createDatabase(ADMIN_DATABASE_URL, { poolMax: 1 });
  try {
    await run(db);
  } finally {
    await closeDatabase(db);
  }
}

async function borrarFuente() {
  await enElServidor(async (db) => {
    // With `force`: the connections the app left open to this database do not block it.
    await db.execute(sql`drop database if exists ${sql.identifier(FUENTE.base)} with (force)`);
    await db.execute(sql`drop role if exists ${sql.identifier(FUENTE.usuario)}`);
    await db.execute(sql`drop role if exists ${sql.identifier(EDITORA.usuario)}`);
    await db.execute(sql`drop role if exists ${sql.identifier(ADMINISTRADORA.usuario)}`);
  });
}

test.beforeAll(async () => {
  await borrarFuente();
  await enElServidor(async (db) => {
    await db.execute(sql`create database ${sql.identifier(FUENTE.base)}`);
    // A definition statement does not admit parameters: the password is a constant of this test.
    const clave = sql.raw(`'${FUENTE.clave}'`);
    await db.execute(sql`create role ${sql.identifier(FUENTE.usuario)} login password ${clave}`);
    const otra = sql.raw(`'${EDITORA.clave}'`);
    await db.execute(sql`create role ${sql.identifier(EDITORA.usuario)} login password ${otra}`);
    const admin = sql.identifier(ADMINISTRADORA.usuario);
    const suya = sql.raw(`'${ADMINISTRADORA.clave}'`);
    await db.execute(sql`create role ${admin} login password ${suya}`);
    await db.execute(sql`grant pg_read_server_files to ${admin}`);
  });
  // The permission to create goes on the source database, not on the server's.
  const enLaBase = new URL(ADMIN_DATABASE_URL);
  enLaBase.pathname = `/${FUENTE.base}`;
  const db = createDatabase(enLaBase.toString(), { poolMax: 1 });
  try {
    await db.execute(sql`grant create on schema public to ${sql.identifier(EDITORA.usuario)}`);
  } finally {
    await closeDatabase(db);
  }
});

test.afterAll(async () => {
  await borrarFuente();
});

const API = `/api/w/${ESPACIO.direccion}`;
const LISTA = `/w/${ESPACIO.direccion}/connections`;
// With more than one connector installed, `new` shows the gallery: the Postgres form is asked by
// its connector.
const NUEVA_POSTGRES = `${LISTA}/new?connector=postgres`;

test.beforeEach(async () => {
  await resetInstallation();
});

async function llenarFormulario(
  page: Page,
  over: { usuario?: string; clave?: string; puerto?: string } = {},
) {
  await page.getByLabel("Nombre de la conexión").fill("Ventas de prueba");
  await page.getByLabel("Servidor", { exact: true }).fill(FUENTE.servidor);
  await page.getByLabel("Puerto", { exact: true }).fill(over.puerto ?? FUENTE.puerto);
  await page.getByLabel("Base de datos", { exact: true }).fill(FUENTE.base);
  await page.getByLabel("Usuario", { exact: true }).fill(over.usuario ?? FUENTE.usuario);
  await page.getByLabel("Contraseña", { exact: true }).fill(over.clave ?? FUENTE.clave);
  // Encryption goes folded among the advanced options. The test server does not encrypt.
  await page.getByText("Opciones avanzadas").click();
  await page.getByLabel("Cifrado de la conexión").selectOption({ label: "No cifrar" });
}

test("crear, probar, editar y eliminar una conexión sin que ningún secreto vuelva a la pantalla", async ({
  page,
}) => {
  await completarPrimerArranque(page);

  // The section appears in the navigation and starts empty.
  await expect(page.getByRole("link", { name: "Conexiones" }).first()).toBeVisible();
  await page.goto(LISTA);
  await expect(page.getByText("Todavía no hay conexiones.")).toBeVisible();

  // With more than one connector installed, what to connect to is chosen first. Each brings its
  // fields.
  await page.getByRole("link", { name: "Nueva conexión" }).click();
  await expect(page.getByRole("heading", { name: "Elige a qué te conectas" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Servicio web con JSON/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Bodega de datos en la nube/ })).toBeVisible();
  await page.getByRole("link", { name: /Base de datos PostgreSQL/ }).click();
  await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();

  // What is required is marked before going out to the server.
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(page.getByText("Este campo es obligatorio.").first()).toBeVisible();

  await llenarFormulario(page);

  // The test by steps, with the data that is written and without saving anything.
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toBeVisible();
  await expect(prueba).toHaveAttribute("data-ok", "true");
  for (const paso of ["resolve", "connect", "authenticate", "read", "write_check"]) {
    await expect(prueba.locator(`[data-step=${paso}]`)).toHaveAttribute("data-status", "passed");
  }
  await expect(page.getByText("Versión de la fuente: PostgreSQL")).toBeVisible();
  // This account only reads.
  await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "not_detected");

  // Creating leads to the connection.
  await page.getByRole("button", { name: "Crear conexión" }).click();
  await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
  const id = page.url().split("/").pop() ?? "";
  await expect(page.getByRole("heading", { name: "Ventas de prueba" })).toBeVisible();
  await expect(page.getByLabel("Servidor", { exact: true })).toHaveValue(FUENTE.servidor);
  // The secret does not come back: the field is empty and says there is one saved.
  await expect(page.getByLabel("Contraseña", { exact: true })).toHaveValue("");
  await expect(
    page.getByText("Hay un valor guardado. Déjalo vacío para conservarlo."),
  ).toBeVisible();

  // No route returns the secret, neither the list nor the detail.
  for (const ruta of [`${API}/connections`, `${API}/connections/${id}`]) {
    const respuesta = await page.request.get(ruta);
    expect(respuesta.status()).toBe(200);
    const cuerpo = await respuesta.text();
    expect(cuerpo).not.toContain(FUENTE.clave);
    expect(cuerpo).toContain('"storedSecrets":["password"]');
  }

  // Testing the saved one notes when and how it came out.
  await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
  await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
  await expect(page.getByText("Funcionó").first()).toBeVisible();

  // Changing a readable value forces writing the saved secret again (ADR 0024).
  await page.getByLabel("Base de datos", { exact: true }).fill("template1");
  await expect(
    page.getByText(
      "Escríbelo otra vez: cambiaste datos de la conexión y el valor guardado no se reutiliza.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Este campo es obligatorio.")).toBeVisible();
  await page.getByLabel("Contraseña", { exact: true }).fill(FUENTE.clave);
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  await expect(page.getByLabel("Contraseña", { exact: true })).toHaveValue("");

  // What was just saved is the new starting point: another save that does not touch the connection
  // data (here, only the name) does not ask for the secret again.
  await expect(
    page.getByText("Hay un valor guardado. Déjalo vacío para conservarlo."),
  ).toBeVisible();
  await page.getByLabel("Nombre de la conexión").fill("Ventas de prueba dos");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByRole("heading", { name: "Ventas de prueba dos" })).toBeVisible();
  await expect(page.getByText("Este campo es obligatorio.")).toHaveCount(0);

  // And what is saved can still be tested.
  await page.reload();
  await expect(page.getByLabel("Base de datos", { exact: true })).toHaveValue("template1");
  await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
  await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");

  // Deleting asks for a second confirmation and goes back to the empty list.
  await page.getByRole("button", { name: "Eliminar conexión" }).click();
  await page.getByRole("button", { name: "Sí, eliminar" }).click();
  await page.waitForURL(LISTA);
  await expect(page.getByText("Todavía no hay conexiones.")).toBeVisible();
  expect((await page.request.get(`${API}/connections/${id}`)).status()).toBe(404);
});

test("una cuenta que puede escribir se advierte: la credencial es la única garantía de solo lectura", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  await llenarFormulario(page, EDITORA);
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
  await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "detected");
  await expect(page.getByText("Esta credencial puede escribir en la fuente.")).toBeVisible();
});

test("elegir que la conexión no vaya cifrada muestra un aviso, y se puede elegir igual", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  await page.getByText("Opciones avanzadas").click();
  const cifrado = page.getByLabel("Cifrado de la conexión");
  const aviso = page.getByText("Con esta opción nada va cifrado.");
  await expect(cifrado).toBeVisible();
  await expect(aviso).toHaveCount(0);
  await cifrado.selectOption({ label: "No cifrar" });
  await expect(aviso).toBeVisible();
  await expect(cifrado).toHaveAccessibleDescription(/Con esta opción nada va cifrado\./);
  await cifrado.selectOption({ label: "Cifrar sin verificar" });
  await expect(aviso).toHaveCount(0);
});

test("si con esa cuenta no se va a consultar, la prueba lo dice de frente aunque haya llegado a la fuente", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  await llenarFormulario(page, EDITORA);
  // The report is that of the server for a connector that asks for an account that does not write
  // (`connections.test.ts`): here what is looked at is what the screen does with it.
  await page.route("**/connections/test", (route) =>
    route.fulfill({
      json: {
        report: {
          ok: true,
          steps: [{ step: "read", status: "passed" }],
          writeAccess: "detected",
          queriesRefused: true,
        },
      },
    }),
  );
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toHaveAttribute("data-ok", "false");
  await expect(prueba.getByRole("status")).toHaveText(
    "La fuente responde, pero con esta credencial no se va a consultar.",
  );
  await expect(page.getByTestId("write-access")).toContainText("ninguna consulta va a correr");
  await expect(page.getByText("La conexión funciona.")).toHaveCount(0);
});

test("una cuenta que administra el servidor se rechaza, al probar y ya guardada, con las órdenes para crear otra", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const esperar = async () => {
    const prueba = page.getByTestId("test-result");
    await expect(prueba).toHaveAttribute("data-ok", "false");
    await expect(prueba.locator("[data-step=read]")).toHaveAttribute("data-status", "failed");
    await expect(prueba.getByTestId("source-help")).toContainText("cuenta que solo lea");
    await expect(prueba.getByTestId("source-help-code")).toContainText(
      "create role mixto_reader login",
    );
    await expect(prueba.getByTestId("source-help-code")).toContainText(
      `grant connect on database "${FUENTE.base}"`,
    );
  };
  await page.goto(NUEVA_POSTGRES);
  await llenarFormulario(page, ADMINISTRADORA);
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await esperar();

  // A connection saved earlier with that account says the same.
  await page.getByRole("button", { name: "Crear conexión" }).click();
  await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
  await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
  await esperar();
});

test("una prueba que falla dice en qué paso y por qué", async ({ page }) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  // A port where nobody listens.
  await llenarFormulario(page, { puerto: "1" });
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toHaveAttribute("data-ok", "false");
  await expect(prueba.locator("[data-status=failed]")).toHaveCount(1);
  await expect(prueba.getByText("No se pudo llegar a la fuente.")).toBeVisible();
  // The original source message is one click away, for whoever administers the connection.
  await prueba.getByText("Mensaje de la fuente").click();
  await expect(prueba.locator("pre")).toBeVisible();
  // The written secret does not appear in the diagnosis.
  expect(await prueba.textContent()).not.toContain(FUENTE.clave);
});

test("un destino que la instalación no permite falla en el primer paso, con su motivo", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  await llenarFormulario(page);
  // A cloud metadata address: the network gateway never lets one reach there (ADR 0025).
  await page.getByLabel("Servidor", { exact: true }).fill("169.254.169.254");
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toHaveAttribute("data-ok", "false");
  await expect(prueba.locator("[data-step=resolve]")).toHaveAttribute("data-status", "failed");
  await expect(prueba.getByText("Los datos de la conexión no sirven")).toBeVisible();
  expect(await prueba.textContent()).not.toContain(FUENTE.clave);

  // With a screen already loaded, the API keeps responding each error with its code: screens and
  // routes share the connector registry, and an error that crosses from one to another cannot come
  // out as an internal failure.
  const desconocido = await page.request.post(`${API}/connections`, {
    data: { name: "x", connectorId: "no-instalado", config: {} },
  });
  expect(desconocido.status()).toBe(404);
  expect(((await desconocido.json()) as { error: { code: string } }).error.code).toBe("not_found");
});

test("pasado el límite de pruebas, la API responde 429 con cuánto esperar y la pantalla lo dice (ADR 0125)", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  await llenarFormulario(page);
  // To an address the network gateway always rejects: each test fails at the first step, without
  // going out to the network, and even so counts. Thirty drafts per hour from the factory.
  const origin = new URL(page.url()).origin;
  const borrador = {
    data: {
      connectorId: "postgres",
      config: {
        host: "169.254.169.254",
        port: 5432,
        database: FUENTE.base,
        user: FUENTE.usuario,
        password: FUENTE.clave,
      },
    },
    headers: { origin },
  };
  for (let i = 0; i < 30; i += 1) {
    const hecha = await page.request.post(`${API}/connections/test`, borrador);
    expect(hecha.status()).toBe(200);
  }
  const rechazada = await page.request.post(`${API}/connections/test`, borrador);
  expect(rechazada.status()).toBe(429);
  const espera = Number(rechazada.headers()["retry-after"]);
  expect(espera).toBeGreaterThan(0);
  expect(espera).toBeLessThanOrEqual(3600);
  const cuerpo = (await rechazada.json()) as {
    error: { code: string; details: { reason: string; retryAfterSeconds: number } };
  };
  expect(cuerpo.error.code).toBe("rate_limited");
  expect(cuerpo.error.details.reason).toBe("connection_test_limit");
  // Neither the password nor the written target come out in the response.
  expect(JSON.stringify(cuerpo)).not.toContain(FUENTE.clave);
  expect(JSON.stringify(cuerpo)).not.toContain("169.254.169.254");

  // The screen says it with its text, in minutes, and does not show a diagnosis.
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(
    page.getByText(/Se hicieron demasiadas pruebas de conexión\. Espera \d+ minutos?/),
  ).toBeVisible();
  await expect(page.getByTestId("test-result")).toHaveCount(0);
});

test("quien solo lee no ve las conexiones ni puede usar su API", async ({ page, browser }) => {
  await completarPrimerArranque(page);
  const enlace = await invitar(page, INVITADO.correo, "Lector");
  const lectora = await browser.newContext({ locale: "es-ES" });
  const paginaLectora = await lectora.newPage();
  await aceptarInvitacion(paginaLectora, enlace, INVITADO);

  await expect(paginaLectora.getByRole("link", { name: "Conexiones" })).toHaveCount(0);
  await paginaLectora.goto(LISTA);
  await expect(
    paginaLectora.getByRole("heading", { name: "No tienes permiso para ver esto" }),
  ).toBeVisible();
  await paginaLectora.goto(`${LISTA}/new`);
  await expect(
    paginaLectora.getByRole("heading", { name: "No tienes permiso para ver esto" }),
  ).toBeVisible();

  // The API responds the same as the screen, nothing else.
  expect((await paginaLectora.request.get(`${API}/connections`)).status()).toBe(403);
  expect((await paginaLectora.request.get(`${API}/connectors`)).status()).toBe(403);
  const crear = await paginaLectora.request.post(`${API}/connections`, {
    data: { name: "x", connectorId: "postgres", config: {} },
    headers: { origin: new URL(paginaLectora.url()).origin },
  });
  expect(crear.status()).toBe(403);
  await lectora.close();

  // Without a session, it is not even known that the workspace exists.
  const anonima = await browser.newContext({ locale: "es-ES" });
  const respuesta = await anonima.request.get(`${new URL(page.url()).origin}${API}/connections`);
  expect(respuesta.status()).toBe(401);
  await anonima.close();

  // Whoever administers does see the connector catalog, with the manifest and without any data.
  const catalogo = await page.request.get(`${API}/connectors`);
  expect(catalogo.status()).toBe(200);
  const { connectors } = (await catalogo.json()) as { connectors: { id: string }[] };
  expect(connectors.map((c) => c.id)).toContain("postgres");
});

test("la API rechaza cambiar datos sin reescribir el secreto guardado, y una conexión de una versión más nueva solo deja cambiar el nombre", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const creada = await page.request.post(`${API}/connections`, {
    data: {
      name: "Ventas de prueba",
      connectorId: "postgres",
      config: {
        host: FUENTE.servidor,
        port: Number(FUENTE.puerto),
        database: FUENTE.base,
        user: FUENTE.usuario,
        password: FUENTE.clave,
        sslMode: "disable",
      },
    },
  });
  expect(creada.status()).toBe(201);
  const { connection } = (await creada.json()) as { connection: { id: string } };
  const detalle = `${API}/connections/${connection.id}`;

  // Changing a readable value without writing the secret: the server says which is missing.
  const sinSecreto = await page.request.patch(detalle, {
    data: {
      config: {
        host: FUENTE.servidor,
        port: Number(FUENTE.puerto),
        database: "template1",
        user: FUENTE.usuario,
        sslMode: "disable",
      },
    },
  });
  expect(sinSecreto.status()).toBe(400);
  const rechazo = (await sinSecreto.json()) as {
    error: { details: { reason: string; problems: { field: string }[] } };
  };
  expect(rechazo.error.details.reason).toBe("secrets_required");
  expect(rechazo.error.details.problems.map((p) => p.field)).toEqual(["password"]);

  // A newer version of the connector wrote it: the screen only lets the name be changed.
  await withDatabase(async (db) => {
    await db.execute(sql`update connection set settings_version = 99`);
  });
  await page.goto(`${LISTA}/${connection.id}`);
  await expect(page.getByText("Esta conexión la guardó una versión más nueva")).toBeVisible();
  await expect(page.getByLabel("Servidor", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Probar con estos datos" })).toHaveCount(0);
  await page.getByLabel("Nombre de la conexión").fill("Ventas renombrada");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Cambios guardados")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Ventas renombrada" })).toBeVisible();
});

test("una conexión que usan datasets no se elimina y la pantalla dice por qué", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const creada = await page.request.post(`${API}/connections`, {
    data: {
      name: "Ventas de prueba",
      connectorId: "postgres",
      config: {
        host: FUENTE.servidor,
        port: Number(FUENTE.puerto),
        database: FUENTE.base,
        user: FUENTE.usuario,
        password: FUENTE.clave,
        sslMode: "disable",
      },
    },
  });
  const { connection } = (await creada.json()) as { connection: { id: string } };
  const dataset = await page.request.post(`${API}/datasets`, {
    data: { connectionId: connection.id, name: "Ventas del mes" },
  });
  expect(dataset.status()).toBe(201);

  // Through the API: 409 with the reason and how many use it.
  const rechazo = await page.request.delete(`${API}/connections/${connection.id}`);
  expect(rechazo.status()).toBe(409);
  const cuerpo = (await rechazo.json()) as {
    error: { code: string; details: Record<string, unknown> };
  };
  expect(cuerpo.error.code).toBe("conflict");
  expect(cuerpo.error.details).toMatchObject({ reason: "in_use", datasets: 1 });

  // Through the screen: the same reason, in plain words, and the connection is still there.
  await page.goto(`${LISTA}/${connection.id}`);
  await page.getByRole("button", { name: "Eliminar conexión" }).click();
  await page.getByRole("button", { name: "Sí, eliminar" }).click();
  await expect(
    page.getByText(
      "Esta conexión la usa 1 dataset: quita o cambia ese dataset antes de eliminarla.",
    ),
  ).toBeVisible();
  expect((await page.request.get(`${API}/connections/${connection.id}`)).status()).toBe(200);
});
