/**
 * El almacén S3 no sigue redirecciones: una respuesta que manda a otra dirección, quizás
 * sin cifrar, no se lleva el contenido del archivo. Los servidores son de mentira y locales, y
 * las llaves son inventadas.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createS3FileStore } from "./s3";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("una redirección del almacén", () => {
  it("guardar y leer fallan, y la otra dirección no recibe nada", async () => {
    let reached = 0;
    const elsewhere = createServer((_request, response) => {
      reached += 1;
      response.end("de otro servidor");
    });
    const target = await listen(elsewhere);
    const storage = createServer((request, response) => {
      request.resume();
      response.writeHead(307, { location: `${target}${request.url}` }).end();
    });
    try {
      const store = createS3FileStore({
        endpoint: await listen(storage),
        region: "region-1",
        bucket: "mixto",
        accessKeyId: "id",
        secretAccessKey: "secreto-inventado",
        urlStyle: "path",
      });
      const redirected = { details: { status: 307 } };
      await expect(store.put("a.txt", Buffer.from("contenido"))).rejects.toMatchObject(redirected);
      await expect(store.get("a.txt")).rejects.toMatchObject(redirected);
      expect(reached).toBe(0);
    } finally {
      storage.close();
      elsewhere.close();
    }
  });
});
