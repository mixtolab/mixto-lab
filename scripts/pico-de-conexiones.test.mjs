import assert from "node:assert/strict";
import { test } from "node:test";
import { picoDeConexiones } from "./pico-de-conexiones.mjs";

const T = "2031-01-02 03:04:05.";
const entra = (pid, app, ms) =>
  `${T}${ms} UTC [${pid}] LOG:  connection authorized: user=u database=d application_name=${app}`;
const sale = (pid, ms) =>
  `${T}${ms} UTC [${pid}] LOG:  disconnection: session time: 0:00:01 user=u`;

test("cuenta el pico exacto, aunque dure un instante, y dice quién lo puso", () => {
  const registro = [
    entra(1, "a", "001"),
    entra(2, "a", "002"),
    entra(3, "b", "003"),
    sale(1, "004"),
    sale(2, "005"),
    sale(3, "006"),
    entra(4, "c", "007"),
    sale(4, "008"),
  ].join("\n");
  const r = picoDeConexiones(registro);
  assert.equal(r.pico, 3);
  assert.equal(r.cuando, `${T}003 UTC`);
  assert.deepEqual(r.quien, { a: 2, b: 1 });
  assert.equal(r.abiertasAlFinal, 0);
});

test("una conexión rechazada tras autorizarse (FATAL) no queda abierta", () => {
  const registro = [
    entra(1, "a", "001"),
    `${T}002 UTC [1] FATAL:  too many connections for role "x"`,
    entra(2, "a", "003"),
    sale(2, "004"),
  ].join("\n");
  const r = picoDeConexiones(registro);
  assert.equal(r.pico, 1);
  assert.equal(r.abiertasAlFinal, 0);
});

test("acepta la hora que Docker antepone a cada línea y las líneas que no son de conexiones", () => {
  const registro = [
    `2031-01-02T03:04:05.000000000Z ${entra(7, "x", "001")}`,
    `2031-01-02T03:04:05.100000000Z ${T}002 UTC [1] LOG:  checkpoint complete`,
    `2031-01-02T03:04:05.200000000Z ${sale(7, "003")}`,
  ].join("\n");
  assert.equal(picoDeConexiones(registro).pico, 1);
  assert.equal(picoDeConexiones("").pico, 0);
});
