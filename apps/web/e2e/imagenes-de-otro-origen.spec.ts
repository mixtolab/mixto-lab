/**
 * Las imágenes de otro origen pasan por la app (ADR 0212). Una página publicada con el widget
 * de prueba de imágenes: la foto de cada tienda sale de una columna de los datos y la marca la
 * escribió el autor, las dos en un origen ajeno. El recorrido mira que se vean y que el navegador
 * nunca llame a ese origen: solo a la ruta de imágenes del propio.
 *
 * El origen ajeno es un servidor que el recorrido levanta en este equipo
 * (`FLOWS_IMAGE_ORIGIN_PORT`) con un nombre de `.test`. La puerta de producción no llega a esta
 * máquina: la instalación de los recorridos arranca con `origen-de-imagenes.ts`, que solo lleva a
 * este servidor. Todo es inventado.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { crc32, deflateSync } from "node:zlib";
import { plainColumn } from "@mixto/core";
import { resetInstallation } from "./db";
import { FLOWS_IMAGE_ORIGIN_HOST, FLOWS_IMAGE_ORIGIN_PORT } from "./env";
import { expect, test } from "./fixtures";
import { conectarFuente, crearFuente, type Fuente } from "./fuente";
import { completarPrimerArranque, ESPACIO } from "./helpers";
import { celda, crearPagina, rutaDe } from "./visor";

const API = `/api/w/${ESPACIO.direccion}`;
const FUENTE: Fuente = { nombre: "imagenes_prueba", clave: "clave-inventada-de-imagenes-1" };
const ORIGEN = `https://${FLOWS_IMAGE_ORIGIN_HOST}`;
const TITULO = "Fotos de las tiendas";

/** Un PNG de verdad, de 3×2 píxeles de un color, para que el navegador lo dibuje. */
function png(r: number, g: number, b: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(3, 0);
  header.writeUInt32BE(2, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.from([0, r, g, b, r, g, b, r, g, b]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat([row, row]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const IMAGENES: Readonly<Record<string, Buffer>> = {
  "/tiendas/norte.png": png(200, 40, 40),
  "/tiendas/sur.png": png(40, 40, 200),
  "/marca.png": png(40, 160, 40),
};

/** Lo que recibió el origen ajeno: de quién viene cada pedido lo dicen sus cabeceras. */
interface Pedido {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
}

let origen: Server;
const recibidos: Pedido[] = [];

test.beforeAll(async () => {
  origen = createServer((req, res) => {
    const path = req.url ?? "/";
    recibidos.push({ path, headers: req.headers });
    const imagen = IMAGENES[path];
    if (imagen === undefined) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "image/png", "content-length": imagen.length });
    res.end(imagen);
  });
  await new Promise<void>((resolve) =>
    origen.listen(FLOWS_IMAGE_ORIGIN_PORT, "127.0.0.1", resolve),
  );
});
test.afterAll(async () => {
  await new Promise((resolve) => origen.close(resolve));
});
test.beforeEach(async () => {
  recibidos.length = 0;
  await resetInstallation();
});

test("la imagen de otro origen se ve, y el navegador solo llama al propio", async ({ page }) => {
  await completarPrimerArranque(page);
  await crearFuente(FUENTE, {
    tiendas: `select * from (values ('Norte', '${ORIGEN}/tiendas/norte.png'), ('Sur', '${ORIGEN}/tiendas/sur.png')) as v(tienda, foto)`,
  });
  const conexion = await conectarFuente(page.request, FUENTE, "Tiendas con foto");
  const creado = await page.request.post(`${API}/datasets`, {
    data: { connectionId: conexion, name: "Fotos de tiendas" },
  });
  expect(creado.status()).toBe(201);
  const { id: dataset } = (await creado.json()) as { id: string };
  const borrador = await page.request.put(`${API}/datasets/${dataset}/draft`, {
    data: {
      query: "select tienda, foto from tiendas order by tienda",
      definition: {
        parameters: [],
        columns: [plainColumn("tienda", "text"), plainColumn("foto", "text")],
        references: [],
        summaryOf: null,
      },
      expectedRevision: 1,
    },
  });
  expect(borrador.status()).toBe(200);
  expect(
    (
      await page.request.post(`${API}/datasets/${dataset}/versions`, { data: { publish: true } })
    ).status(),
  ).toBe(201);
  const caja = { x: 0, y: 0, w: 6, h: 3 };
  await crearPagina(page, dataset, "fotos", [
    {
      id: "fotos",
      type: "x-mixto-prueba-imagen",
      typeVersion: 1,
      title: TITULO,
      layout: { phone: { ...caja, w: 12 }, tablet: caja, desktop: caja },
      options: { photo: { kind: "field", field: "foto" }, logo: `${ORIGEN}/marca.png` },
      data: { dataset: "ventas", params: {}, slots: { values: ["tienda", "foto"] } },
    },
  ]);

  // Cada pedido del navegador, con o sin respuesta (uno a un nombre que no existe falla, pero se ve).
  const pedidos: URL[] = [];
  page.on("request", (request) => pedidos.push(new URL(request.url())));
  await page.goto(rutaDe("fotos"));

  const imagenes = celda(page, TITULO).locator("img[data-mx-image]");
  await expect(imagenes).toHaveCount(3);
  // Se ven: cada una cargó y tiene el ancho del PNG que sirvió el origen ajeno.
  await expect
    .poll(() =>
      imagenes.evaluateAll((all) =>
        all.map((img) => (img instanceof HTMLImageElement && img.complete ? img.naturalWidth : 0)),
      ),
    )
    .toEqual([3, 3, 3]);
  const fuentes = await imagenes.evaluateAll((all) =>
    all.map((img) => (img instanceof HTMLImageElement ? new URL(img.src) : null)?.pathname),
  );
  expect(fuentes.every((p) => p?.endsWith("/images"))).toBe(true);

  // El navegador nunca llamó al origen ajeno, ni por su nombre ni por su puerto.
  const ajenos = pedidos.filter(
    (u) => u.hostname === FLOWS_IMAGE_ORIGIN_HOST || u.port === String(FLOWS_IMAGE_ORIGIN_PORT),
  );
  expect(ajenos.map(String)).toEqual([]);
  const propios = new Set(pedidos.map((u) => u.origin));
  expect([...propios]).toEqual([new URL(page.url()).origin]);
  expect(pedidos.filter((u) => u.pathname.endsWith("/images"))).toHaveLength(3);

  // Lo trajo la app, una vez cada una, sin nada de quien mira.
  expect(recibidos.map((r) => r.path).sort()).toEqual([
    "/marca.png",
    "/tiendas/norte.png",
    "/tiendas/sur.png",
  ]);
  for (const { headers } of recibidos) {
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    expect(headers["user-agent"]).toBe("MixtoLab-imagenes/1");
  }

  // La respuesta del propio origen: el tipo reconocido, sin adivinar.
  const [primera] = await imagenes.evaluateAll((all) =>
    all.map((img) => (img instanceof HTMLImageElement ? img.src : "")),
  );
  const respuesta = await page.request.get(primera ?? "");
  expect(respuesta.status()).toBe(200);
  expect(respuesta.headers()["content-type"]).toBe("image/png");
  expect(respuesta.headers()["x-content-type-options"]).toBe("nosniff");
  // `proxy.ts` pone `no-store` en cada respuesta y Next no deja que la ruta la cambie (ADR 0212):
  // la dirección nombra la fila por su número, así que el navegador no guarda nada.
  expect(respuesta.headers()["cache-control"]).toBe("no-store");
  // La política es la de toda la app (la pone `proxy.ts`, ADR 0058): sin código de afuera.
  const politica = respuesta.headers()["content-security-policy"] ?? "";
  expect(politica).toContain("default-src 'self'");
  expect(politica).toContain("img-src 'self' data:");
  // Ya estaba copiada: el origen ajeno no recibió otro pedido.
  expect(recibidos).toHaveLength(3);
});
