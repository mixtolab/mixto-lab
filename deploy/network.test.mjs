// La red interna del modo servidor (ADR 0120). El tramo del programador al proxy y de este a
// la app va en HTTP, y eso solo basta mientras (1) nada de lo que viaja por ahí sale de la máquina y
// (2) ningún contenedor puede escuchar a los otros. Estas pruebas cuidan las dos cosas en el
// compose, sin Docker.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const COMPOSE = readFileSync(join(import.meta.dirname, "server", "compose.yaml"), "utf8");
const CADDYFILE = readFileSync(join(import.meta.dirname, "server", "Caddyfile"), "utf8");

/** Los servicios del compose: nombre y su texto, hasta el siguiente servicio o sección. */
function services(text) {
  const lines = text.split("\n");
  const start = lines.indexOf("services:");
  assert.ok(start >= 0, "falta `services:`");
  const found = [];
  let current = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const header = /^ {2}([a-z][a-z0-9_-]*):\s*$/.exec(line);
    if (header) {
      current = { name: header[1], lines: [] };
      found.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return found.map((service) => ({ name: service.name, text: service.lines.join("\n") }));
}

describe("deploy/server/compose.yaml: la red interna", () => {
  const all = services(COMPOSE);

  it("trae los siete servicios que se esperan", () => {
    assert.deepEqual(
      all.map((service) => service.name),
      ["db", "migrate", "app", "redis", "proxy", "scheduler", "backup"],
    );
  });

  it("cada servicio deja sin sockets crudos (NET_RAW), para que uno comprometido no escuche a los demás", () => {
    for (const service of all) {
      assert.match(
        service.text,
        /^ {4}cap_drop: \[NET_RAW\]$/m,
        `el servicio ${service.name} no declara \`cap_drop: [NET_RAW]\``,
      );
    }
  });

  it("solo el proxy publica puertos, y ninguno es el 8080 del tramo interno", () => {
    for (const service of all) {
      const publishes = /^ {4}ports:/m.test(service.text);
      assert.equal(publishes, service.name === "proxy", `puertos de ${service.name}`);
    }
    const proxy = all.find((service) => service.name === "proxy");
    assert.ok(proxy);
    assert.doesNotMatch(proxy.text, /8080/, "el proxy no puede publicar el puerto interno");
    assert.doesNotMatch(COMPOSE, /^ {4}expose:/m);
  });

  it("el programador llama al proxy por la red interna, al puerto que el Caddyfile no publica", () => {
    const scheduler = all.find((service) => service.name === "scheduler");
    assert.ok(scheduler);
    assert.match(scheduler.text, /TICK_URL: http:\/\/proxy:8080\/api\/internal\/tick$/m);
    // El bloque del puerto interno existe y el sitio público corta esa ruta.
    assert.match(CADDYFILE, /^:8080 \{/m);
    assert.match(CADDYFILE, /@internal path \/api\/internal\/\*\n\s*respond @internal 404/);
  });

  it("plain http goes to the address of the installation, with its port", () => {
    const proxy = all.find((service) => service.name === "proxy");
    assert.ok(proxy);
    assert.match(proxy.text, /^ {6}APP_URL: \$\{APP_URL:\?/m);
    // Caddy's own redirect always leaves the port out, so it has to be off for ours to answer.
    assert.match(CADDYFILE, /^\tauto_https disable_redirects$/m);
    assert.match(CADDYFILE, /^:80 \{\n\tredir \{\$APP_URL\}\{uri\} 308\n\}$/m);
  });

  it("no hay una red declarada que saque el tramo interno de la máquina", () => {
    // Una red `overlay` o un `network_mode: host` cambian lo que el ADR 0120 supone.
    assert.doesNotMatch(COMPOSE, /driver:\s*overlay/);
    assert.doesNotMatch(COMPOSE, /network_mode:/);
  });
});
