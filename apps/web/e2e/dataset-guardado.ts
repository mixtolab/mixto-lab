import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "./fixtures";
import { conectarFuente, type Fuente } from "./fuente";
import { ESPACIO } from "./helpers";
import { openPanel } from "./table";

/** What is common to the walkthroughs of a saved dataset (F4 task 3, ADR 0269), on desktop and phone. */
export const API = `/api/w/${ESPACIO.direccion}`;

/** A dataset published over the `ventas` table of the source. Each row with `total` 0 makes it fail. */
export async function prepararDataset(
  page: Page,
  fuente: Fuente,
  nombre: string,
  consulta = `select id, 1000 / total as razon from ${fuente.nombre}.ventas order by id`,
): Promise<string> {
  const conexion = await conectarFuente(page.request, fuente, `Conexión de ${nombre}`);
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: nombre },
  });
  const { id } = (await creado.json()) as { id: string };
  await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: consulta,
      definition: { parameters: [], columns: [], references: [], summaryOf: null },
      expectedRevision: 1,
    },
  });
  const publicada = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(publicada.status()).toBe(201);
  return id;
}

export async function filasPublicadas(
  request: APIRequestContext,
  dataset: string,
): Promise<{ filas: number; guardado: boolean }> {
  const respuesta = await request.post(`${API}/queries/run`, {
    data: { datasetId: dataset, source: "published" },
  });
  expect(respuesta.status()).toBe(200);
  const { rows, saved } = (await respuesta.json()) as { rows: unknown[]; saved: unknown };
  return { filas: rows.length, guardado: saved !== null };
}

export async function abrirGuardado(page: Page, dataset: string): Promise<void> {
  await page.goto(`/w/${ESPACIO.direccion}/datasets/${dataset}`);
  await openPanel(page, "reading");
  await expect(page.getByRole("heading", { name: "De dónde se lee" })).toBeVisible();
}
