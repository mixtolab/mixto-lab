/** Lo que comparten los recorridos de «Modelos», en escritorio y en teléfono. */

import { plainColumn } from "@mixto/core";
import { expect, type Page } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { ESPACIO } from "./helpers";

const API = `/api/w/${ESPACIO.direccion}`;

export const MODELO = "Comercial";

/** Una descripción larga: la tabla de métricas tiene que bajarla de línea, no ensancharse. */
export const DESCRIPCION =
  "Lo vendido en el periodo, sumando cada boleta con su descuento ya aplicado y sin contar las " +
  "devoluciones, que se informan aparte para que nadie las reste dos veces al comparar tiendas.";

/** Publica por la API un dataset de ventas inventadas, que es de lo que parte un modelo. */
export async function publicarVentas(page: Page, fuente: Fuente): Promise<void> {
  await crearFuente(fuente, {
    ventas: "select * from (values (1, 'Centro', 120), (2, 'Bahía', 330)) as v(id, tienda, monto)",
  });
  const conexion = await conectarFuente(page.request, fuente, "Ventas inventadas");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Ventas" },
  });
  expect(creado.status()).toBe(201);
  const { id } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${id}/draft`, {
    data: {
      query: "select id, tienda, monto from ventas",
      definition: {
        parameters: [],
        columns: [
          plainColumn("id", "integer"),
          plainColumn("tienda", "text"),
          plainColumn("monto", "integer"),
        ],
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(borrador.status(), await borrador.text()).toBe(200);
  const version = await page.request.post(`${API}/datasets/${id}/versions`, {
    data: { publish: true },
  });
  expect(version.status()).toBe(201);
}

/** Arma un modelo con una métrica y lo publica, por la pantalla. Parte en la lista de modelos. */
export async function armarModelo(page: Page): Promise<void> {
  await page.goto(`/w/${ESPACIO.direccion}/models`);
  await page.getByRole("button", { name: "Nuevo modelo", exact: true }).click();
  await page.getByLabel("Nombre", { exact: true }).fill(MODELO);
  await page.getByRole("button", { name: "Crear modelo" }).click();
  await page.waitForURL(/\/models\/[0-9a-f-]+$/);
  await page.getByLabel("Dataset", { exact: true }).selectOption({ label: "Ventas" });
  await page.getByRole("button", { name: "Agregar al modelo" }).click();
  await page.getByRole("tab", { name: "Métricas", exact: true }).click();
  await page.getByRole("button", { name: "Agregar métrica" }).click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByLabel("Nombre de la métrica").fill("Venta");
  await dialogo.getByLabel("Qué es (opcional)").fill(DESCRIPCION);
  await dialogo.getByLabel("Operación").selectOption({ label: "Sumar" });
  await dialogo.getByLabel("Columna", { exact: true }).selectOption({ label: "monto" });
  await dialogo.getByRole("button", { name: "Guardar métrica" }).click();
  await page.getByRole("button", { name: "Publicar", exact: true }).click();
  await expect(page.getByText("Publicado como versión 1.", { exact: false })).toBeVisible();
}
