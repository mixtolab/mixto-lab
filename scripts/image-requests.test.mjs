import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, before, describe, test } from "node:test";
import { requestJson } from "./image-requests.mjs";

// A server that does what the client sees when the real server already closed a kept
// connection and the notice did not reach it: it answers each connection's first request leaving it open, and
// on a next one over the same connection it closes it without answering. It depends on no clocks and no load.
let server;
let url;
let connections = 0;

before(async () => {
  server = createServer((socket) => {
    connections++;
    let requests = 0;
    socket.on("data", (payload) => {
      if (!payload.toString("latin1").includes("\r\n\r\n")) return;
      requests++;
      if (requests > 1) {
        socket.end();
        return;
      }
      const body = JSON.stringify({ ok: true });
      socket.write(
        `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: keep-alive\r\nkeep-alive: timeout=60\r\n\r\n${body}`,
      );
    });
    socket.on("error", () => {});
  });
  await new Promise((isReady) => server.listen(0, "127.0.0.1", isReady));
  url = `http://127.0.0.1:${server.address().port}/`;
});
after(() => new Promise((isReady) => server.close(isReady)));

describe("the requests of the image test", () => {
  test("each goes on a new connection: none goes out on one the server closed", async () => {
    const before = connections;
    for (let i = 0; i < 3; i++) {
      const r = await requestJson(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { ok: true });
    }
    assert.equal(connections - before, 3);
  });

  test("returns the text, and the JSON only if the text is one", async () => {
    const r = await requestJson(url);
    assert.equal(r.text, '{"ok":true}');
    assert.deepEqual(r.json, { ok: true });
  });
});
