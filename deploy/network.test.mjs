// The internal network of server mode (ADR 0120). The leg from the scheduler to the proxy and from it to
// the app goes over HTTP, and that is only enough while (1) nothing that travels there leaves the machine and
// (2) no container can listen to the others. These tests look after both things in the
// compose file, without Docker.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const COMPOSE = readFileSync(join(import.meta.dirname, "server", "compose.yaml"), "utf8");
const CADDYFILE = readFileSync(join(import.meta.dirname, "server", "Caddyfile"), "utf8");

/** The compose services: name and its text, up to the next service or section. */
function services(text) {
  const lines = text.split("\n");
  const start = lines.indexOf("services:");
  assert.ok(start >= 0, "`services:` is missing");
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

describe("deploy/server/compose.yaml: the internal network", () => {
  const all = services(COMPOSE);

  it("carries the seven expected services", () => {
    assert.deepEqual(
      all.map((service) => service.name),
      ["db", "migrate", "app", "redis", "proxy", "scheduler", "backup"],
    );
  });

  it("every service is left without raw sockets (NET_RAW), so that a compromised one does not listen to the others", () => {
    for (const service of all) {
      assert.match(
        service.text,
        /^ {4}cap_drop: \[NET_RAW\]$/m,
        `the service ${service.name} does not declare \`cap_drop: [NET_RAW]\``,
      );
    }
  });

  it("only the proxy publishes ports, and none is the 8080 of the internal leg", () => {
    for (const service of all) {
      const publishes = /^ {4}ports:/m.test(service.text);
      assert.equal(publishes, service.name === "proxy", `ports of ${service.name}`);
    }
    const proxy = all.find((service) => service.name === "proxy");
    assert.ok(proxy);
    assert.doesNotMatch(proxy.text, /8080/, "the proxy cannot publish the internal port");
    assert.doesNotMatch(COMPOSE, /^ {4}expose:/m);
  });

  it("the scheduler calls the proxy over the internal network, on the port the Caddyfile does not publish", () => {
    const scheduler = all.find((service) => service.name === "scheduler");
    assert.ok(scheduler);
    assert.match(scheduler.text, /TICK_URL: http:\/\/proxy:8080\/api\/internal\/tick$/m);
    // The internal port's block exists and the public site cuts that path.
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

  it("there is no declared network that takes the internal leg out of the machine", () => {
    // An `overlay` network or a `network_mode: host` change what ADR 0120 assumes.
    assert.doesNotMatch(COMPOSE, /driver:\s*overlay/);
    assert.doesNotMatch(COMPOSE, /network_mode:/);
  });
});
