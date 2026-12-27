import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, before, describe, test } from "node:test";
import { pedir } from "./imagen-pedidos.mjs";

// Un servidor que hace lo que ve el cliente cuando el servidor de verdad ya cerró una conexión
// guardada y el aviso no le llegó: contesta el primer pedido de cada conexión dejándola abierta, y
// a uno siguiente por la misma conexión la cierra sin contestar. No depende de relojes ni de carga.
let servidor;
let url;
let conexiones = 0;

before(async () => {
  servidor = createServer((socket) => {
    conexiones++;
    let pedidos = 0;
    socket.on("data", (datos) => {
      if (!datos.toString("latin1").includes("\r\n\r\n")) return;
      pedidos++;
      if (pedidos > 1) {
        socket.end();
        return;
      }
      const cuerpo = JSON.stringify({ ok: true });
      socket.write(
        `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${cuerpo.length}\r\nconnection: keep-alive\r\nkeep-alive: timeout=60\r\n\r\n${cuerpo}`,
      );
    });
    socket.on("error", () => {});
  });
  await new Promise((listo) => servidor.listen(0, "127.0.0.1", listo));
  url = `http://127.0.0.1:${servidor.address().port}/`;
});
after(() => new Promise((listo) => servidor.close(listo)));

describe("los pedidos de la prueba de la imagen", () => {
  test("cada uno va por una conexión nueva: ninguno sale por una que el servidor cerró", async () => {
    const antes = conexiones;
    for (let i = 0; i < 3; i++) {
      const r = await pedir(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { ok: true });
    }
    assert.equal(conexiones - antes, 3);
  });

  test("devuelve el texto, y el JSON solo si el texto lo es", async () => {
    const r = await pedir(url);
    assert.equal(r.text, '{"ok":true}');
    assert.deepEqual(r.json, { ok: true });
  });
});
