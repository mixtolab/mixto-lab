import { closeDatabase, createDatabase } from "@mixto/db";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { ADMIN_DATABASE_URL } from "./env";
import { expect, type Page, test } from "./fixtures";
import { aceptarInvitacion, completarPrimerArranque, ESPACIO, INVITADO, invitar } from "./helpers";

/**
 * El destino de la conexión de prueba es el Postgres que usan estos recorridos. Nada de esto es
 * del producto: el formulario sale solo del manifiesto del conector.
 *
 * La base es una propia de este archivo, creada vacía antes y borrada después: la prueba de la
 * conexión mira todas las tablas de la base (¿puede leer alguna?), y en la base compartida quedan
 * las fuentes que otros recorridos crearon y esta cuenta no puede leer. Con su base, lo que ve la
 * prueba depende solo de este archivo, no del orden de los recorridos (ronda 12 de la tarea 15 de F2).
 */
const SERVIDOR = new URL(ADMIN_DATABASE_URL);
const FUENTE = {
  servidor: SERVIDOR.hostname,
  puerto: SERVIDOR.port || "5432",
  base: "recorrido_conexiones",
  // Una cuenta que solo lee, con una clave que no se parece a ningún otro dato de la prueba.
  usuario: "recorrido_lectora",
  clave: "clave-inventada-de-lectura-7391",
};
// Una cuenta que además puede escribir en la base de la prueba.
const EDITORA = { usuario: "recorrido_editora", clave: "clave-inventada-de-escritura-5124" };
// Una que llega a los archivos del servidor: con una así no se consulta (ADR 0234).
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
    // Con `force`: las conexiones que la app dejó abiertas hacia esta base no la traban.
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
    // Una orden de definición no admite parámetros: la clave es una constante de esta prueba.
    const clave = sql.raw(`'${FUENTE.clave}'`);
    await db.execute(sql`create role ${sql.identifier(FUENTE.usuario)} login password ${clave}`);
    const otra = sql.raw(`'${EDITORA.clave}'`);
    await db.execute(sql`create role ${sql.identifier(EDITORA.usuario)} login password ${otra}`);
    const admin = sql.identifier(ADMINISTRADORA.usuario);
    const suya = sql.raw(`'${ADMINISTRADORA.clave}'`);
    await db.execute(sql`create role ${admin} login password ${suya}`);
    await db.execute(sql`grant pg_read_server_files to ${admin}`);
  });
  // El permiso de crear va en la base de la fuente, no en la del servidor.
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
// Con más de un conector instalado, `new` muestra la galería: el formulario de Postgres se pide
// por su conector.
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
  // El cifrado va plegado entre las opciones avanzadas. El servidor de prueba no cifra.
  await page.getByText("Opciones avanzadas").click();
  await page.getByLabel("Cifrado de la conexión").selectOption({ label: "No cifrar" });
}

test("crear, probar, editar y eliminar una conexión sin que ningún secreto vuelva a la pantalla", async ({
  page,
}) => {
  await completarPrimerArranque(page);

  // La sección aparece en la navegación y empieza vacía.
  await expect(page.getByRole("link", { name: "Conexiones" }).first()).toBeVisible();
  await page.goto(LISTA);
  await expect(page.getByText("Todavía no hay conexiones.")).toBeVisible();

  // Con más de un conector instalado, primero se elige a qué conectarse. Cada uno trae sus campos.
  await page.getByRole("link", { name: "Nueva conexión" }).click();
  await expect(page.getByRole("heading", { name: "Elige a qué te conectas" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Servicio web con JSON/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Bodega de datos en la nube/ })).toBeVisible();
  await page.getByRole("link", { name: /Base de datos PostgreSQL/ }).click();
  await expect(page.getByRole("heading", { name: "Nueva conexión" })).toBeVisible();

  // Lo obligatorio se marca antes de salir al servidor.
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  await expect(page.getByText("Este campo es obligatorio.").first()).toBeVisible();

  await llenarFormulario(page);

  // La prueba por pasos, con los datos que hay escritos y sin guardar nada.
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toBeVisible();
  await expect(prueba).toHaveAttribute("data-ok", "true");
  for (const paso of ["resolve", "connect", "authenticate", "read", "write_check"]) {
    await expect(prueba.locator(`[data-step=${paso}]`)).toHaveAttribute("data-status", "passed");
  }
  await expect(page.getByText("Versión de la fuente: PostgreSQL")).toBeVisible();
  // Esta cuenta solo lee.
  await expect(page.getByTestId("write-access")).toHaveAttribute("data-write", "not_detected");

  // Crear lleva a la conexión.
  await page.getByRole("button", { name: "Crear conexión" }).click();
  await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
  const id = page.url().split("/").pop() ?? "";
  await expect(page.getByRole("heading", { name: "Ventas de prueba" })).toBeVisible();
  await expect(page.getByLabel("Servidor", { exact: true })).toHaveValue(FUENTE.servidor);
  // El secreto no vuelve: el campo está vacío y dice que hay uno guardado.
  await expect(page.getByLabel("Contraseña", { exact: true })).toHaveValue("");
  await expect(
    page.getByText("Hay un valor guardado. Déjalo vacío para conservarlo."),
  ).toBeVisible();

  // Ninguna ruta devuelve el secreto, ni la lista ni el detalle.
  for (const ruta of [`${API}/connections`, `${API}/connections/${id}`]) {
    const respuesta = await page.request.get(ruta);
    expect(respuesta.status()).toBe(200);
    const cuerpo = await respuesta.text();
    expect(cuerpo).not.toContain(FUENTE.clave);
    expect(cuerpo).toContain('"storedSecrets":["password"]');
  }

  // Probar la guardada anota cuándo y cómo salió.
  await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
  await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");
  await expect(page.getByText("Funcionó").first()).toBeVisible();

  // Cambiar un dato legible obliga a escribir de nuevo el secreto guardado (ADR 0024).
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

  // Lo recién guardado es el nuevo punto de partida: otro guardado que no toca los datos de la
  // conexión (aquí, solo el nombre) no vuelve a pedir el secreto.
  await expect(
    page.getByText("Hay un valor guardado. Déjalo vacío para conservarlo."),
  ).toBeVisible();
  await page.getByLabel("Nombre de la conexión").fill("Ventas de prueba dos");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByRole("heading", { name: "Ventas de prueba dos" })).toBeVisible();
  await expect(page.getByText("Este campo es obligatorio.")).toHaveCount(0);

  // Y lo guardado sigue probándose.
  await page.reload();
  await expect(page.getByLabel("Base de datos", { exact: true })).toHaveValue("template1");
  await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
  await expect(page.getByTestId("test-result")).toHaveAttribute("data-ok", "true");

  // Eliminar pide una segunda confirmación y vuelve a la lista vacía.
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
  // El informe es el del servidor para un conector que pide una cuenta que no escriba
  // (`connections.test.ts`): aquí se mira lo que hace la pantalla con él.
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

  // Una conexión guardada antes con esa cuenta dice lo mismo.
  await page.getByRole("button", { name: "Crear conexión" }).click();
  await page.waitForURL(/\/connections\/[0-9a-f-]+$/);
  await page.getByRole("button", { name: "Probar la conexión guardada" }).click();
  await esperar();
});

test("una prueba que falla dice en qué paso y por qué", async ({ page }) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  // Un puerto donde no escucha nadie.
  await llenarFormulario(page, { puerto: "1" });
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toHaveAttribute("data-ok", "false");
  await expect(prueba.locator("[data-status=failed]")).toHaveCount(1);
  await expect(prueba.getByText("No se pudo llegar a la fuente.")).toBeVisible();
  // El mensaje original de la fuente está a un clic, para quien administra la conexión.
  await prueba.getByText("Mensaje de la fuente").click();
  await expect(prueba.locator("pre")).toBeVisible();
  // El secreto escrito no aparece en el diagnóstico.
  expect(await prueba.textContent()).not.toContain(FUENTE.clave);
});

test("un destino que la instalación no permite falla en el primer paso, con su motivo", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  await page.goto(NUEVA_POSTGRES);
  await llenarFormulario(page);
  // Una dirección de metadatos de nube: la puerta a la red nunca deja llegar ahí (ADR 0025).
  await page.getByLabel("Servidor", { exact: true }).fill("169.254.169.254");
  await page.getByRole("button", { name: "Probar con estos datos" }).click();
  const prueba = page.getByTestId("test-result");
  await expect(prueba).toHaveAttribute("data-ok", "false");
  await expect(prueba.locator("[data-step=resolve]")).toHaveAttribute("data-status", "failed");
  await expect(prueba.getByText("Los datos de la conexión no sirven")).toBeVisible();
  expect(await prueba.textContent()).not.toContain(FUENTE.clave);

  // Con una pantalla ya cargada, la API sigue respondiendo cada error con su código: las
  // pantallas y las rutas comparten el registro de conectores, y un error que cruza de unas a
  // otras no puede salir como una falla interna.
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
  // A una dirección que la puerta a la red rechaza siempre: cada prueba falla en el primer paso,
  // sin salir a la red, y aun así cuenta. Treinta borradores por hora de fábrica.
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
  // Ni la clave ni el destino escrito salen en la respuesta.
  expect(JSON.stringify(cuerpo)).not.toContain(FUENTE.clave);
  expect(JSON.stringify(cuerpo)).not.toContain("169.254.169.254");

  // La pantalla lo dice con su texto, en minutos, y no muestra un diagnóstico.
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

  // La API responde lo mismo que la pantalla, no otra cosa.
  expect((await paginaLectora.request.get(`${API}/connections`)).status()).toBe(403);
  expect((await paginaLectora.request.get(`${API}/connectors`)).status()).toBe(403);
  const crear = await paginaLectora.request.post(`${API}/connections`, {
    data: { name: "x", connectorId: "postgres", config: {} },
    headers: { origin: new URL(paginaLectora.url()).origin },
  });
  expect(crear.status()).toBe(403);
  await lectora.close();

  // Sin sesión, ni se sabe que el espacio existe.
  const anonima = await browser.newContext({ locale: "es-ES" });
  const respuesta = await anonima.request.get(`${new URL(page.url()).origin}${API}/connections`);
  expect(respuesta.status()).toBe(401);
  await anonima.close();

  // Quien administra sí ve el catálogo de conectores, con el manifiesto y sin dato alguno.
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

  // Cambiar un dato legible sin escribir el secreto: el servidor dice cuál falta.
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

  // La escribió una versión más nueva del conector: la pantalla solo deja cambiar el nombre.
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

  // Por la API: 409 con el motivo y cuántos la usan.
  const rechazo = await page.request.delete(`${API}/connections/${connection.id}`);
  expect(rechazo.status()).toBe(409);
  const cuerpo = (await rechazo.json()) as {
    error: { code: string; details: Record<string, unknown> };
  };
  expect(cuerpo.error.code).toBe("conflict");
  expect(cuerpo.error.details).toMatchObject({ reason: "in_use", datasets: 1 });

  // Por la pantalla: el mismo motivo, en llano, y la conexión sigue ahí.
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
