import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { sql } from "drizzle-orm";
import { resetInstallation, withDatabase } from "./db";
import { FLOWS } from "./env";
import { expect, type Page, test } from "./fixtures";
import { borrarFuente, conectarFuente, crearFuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { crearLlaveDeAgente } from "./llave-de-agente";

/**
 * F2b task 6 (ADR 0271), with the app assembled and a real Postgres: whoever administers the
 * connection chooses on screen what agents receive, and an external agent notices it on its next
 * call. The sensitive column does not reach it even with the most open level, although the person
 * sees it in the app.
 */
const FUENTE = { nombre: "recorrido_agentes", clave: "clave-inventada-de-agentes-7730" };
const API = `/api/w/${ESPACIO.direccion}`;

test.beforeAll(async () => {
  await crearFuente(FUENTE, {
    cosecha: `select * from (values
      ('loma', 10.50, 'persona-granate'), ('loma', 20.25, 'persona-cobre'),
      ('vega', 7.00, 'persona-cobre'), ('vega', 9.00, 'persona-granate'),
      ('cerro', 99.00, 'persona-lazuli')) as t(parcela, kilos, encargado)`,
  });
});
test.afterAll(async () => {
  await borrarFuente(FUENTE);
});
test.beforeEach(async () => {
  await resetInstallation();
});

async function publicarDataset(page: Page, connectionId: string): Promise<string> {
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId, name: "Cosechas" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select parcela, kilos, encargado from cosecha order by kilos",
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  expect(borrador.status()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
  // The screen that marks a column has its own walkthrough (F4 task 38).
  await withDatabase((db) =>
    db.execute(
      sql`insert into dataset_column_class (workspace_id, dataset_id, column_name, class)
          select workspace_id, id, 'encargado', 'sensitive' from dataset where id = ${id}`,
    ),
  );
  return id;
}

test("quien administra la conexión elige qué recibe un agente, y rige desde su llamada siguiente", async ({
  page,
}) => {
  await completarPrimerArranque(page);
  const conexion = await conectarFuente(page.request, FUENTE, "Bodega");
  const dataset = await publicarDataset(page, conexion);
  const { key } = await crearLlaveDeAgente(FLOWS);
  const client = new Client({ name: "reference-client", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${FLOWS.url}/api/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  const pedir = async (name: string) => {
    const respuesta = await client.callTool({ name, arguments: { dataset } });
    const [primero] = respuesta.content;
    const texto = primero?.type === "text" ? primero.text : "";
    expect(texto).not.toMatch(/persona-/);
    return JSON.parse(texto) as {
      ok: boolean;
      data: { rows: unknown };
      error?: { reason: string };
    };
  };
  const elegir = async (opcion: string) => {
    await page.goto(`/w/${ESPACIO.direccion}/connections/${conexion}`);
    await page.getByLabel("Qué puede recibir un agente").selectOption({ label: opcion });
    await page.getByRole("button", { name: "Guardar lo que reciben los agentes" }).click();
    await expect(page.getByText("Guardado.", { exact: true })).toBeVisible();
    await page.reload();
    await expect(
      page.getByLabel("Qué puede recibir un agente").locator("option:checked"),
    ).toHaveText(opcion);
  };

  try {
    // Without choosing, the installation's holds: rows, with the sensitive column empty.
    expect((await pedir("query_dataset")).data.rows).toEqual([
      ["vega", "7.00", null],
      ["vega", "9.00", null],
      ["loma", "10.50", null],
      ["loma", "20.25", null],
      ["cerro", "99.00", null],
    ]);
    // The person does see it in the app.
    const enLaApp = await page.request.post(`${API}/queries/run`, {
      data: { datasetId: dataset, source: "published" },
    });
    expect(await enLaApp.text()).toContain("persona-lazuli");

    await elegir("Solo cifras resumidas");
    expect((await pedir("query_dataset")).error?.reason).toBe("agent_output_restricted");
    const perfil = await pedir("profile_dataset");
    expect(perfil.data.rows).toBe(5);
    expect(JSON.stringify(perfil)).toContain('"loma"');
    expect(JSON.stringify(perfil)).not.toContain("cerro");

    // Loma and vega have two rows each: with a minimum of three they are no longer named.
    const minimo = page.getByLabel("Filas mínimas detrás de cada cifra");
    await expect(minimo).toHaveValue("2");
    await minimo.fill("0");
    await page.getByRole("button", { name: "Guardar lo que reciben los agentes" }).click();
    await expect(page.locator("#agent-min-rows-error")).toBeVisible();
    await minimo.fill("3");
    await page.getByLabel("Menor y mayor de una columna").selectOption({ label: "No los recibe" });
    await page.getByRole("button", { name: "Guardar lo que reciben los agentes" }).click();
    await expect(page.getByText("Guardado.", { exact: true })).toBeVisible();
    await page.reload();
    await expect(minimo).toHaveValue("3");
    const estricto = JSON.stringify(await pedir("profile_dataset"));
    expect(estricto).not.toMatch(/loma|vega|cerro|99\.00|7\.00/);
    expect(estricto).toContain('"distinct":3');

    await elegir("Ningún dato");
    for (const herramienta of ["query_dataset", "profile_dataset"]) {
      expect((await pedir(herramienta)).error?.reason).toBe("agent_output_restricted");
    }

    await elegir("Lo que diga la instalación (Filas)");
    expect((await pedir("query_dataset")).ok).toBe(true);
  } finally {
    await client.close();
  }
});
