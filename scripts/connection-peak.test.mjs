import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionPeak } from "./connection-peak.mjs";

const T = "2031-01-02 03:04:05.";
const enters = (pid, app, ms) =>
  `${T}${ms} UTC [${pid}] LOG:  connection authorized: user=u database=d application_name=${app}`;
const leaves = (pid, ms) =>
  `${T}${ms} UTC [${pid}] LOG:  disconnection: session time: 0:00:01 user=u`;

test("counts the exact peak, even if it lasts an instant, and says who caused it", () => {
  const logText = [
    enters(1, "a", "001"),
    enters(2, "a", "002"),
    enters(3, "b", "003"),
    leaves(1, "004"),
    leaves(2, "005"),
    leaves(3, "006"),
    enters(4, "c", "007"),
    leaves(4, "008"),
  ].join("\n");
  const r = connectionPeak(logText);
  assert.equal(r.pico, 3);
  assert.equal(r.cuando, `${T}003 UTC`);
  assert.deepEqual(r.quien, { a: 2, b: 1 });
  assert.equal(r.abiertasAlFinal, 0);
});

test("a connection rejected after being authorized (FATAL) is not left open", () => {
  const logText = [
    enters(1, "a", "001"),
    `${T}002 UTC [1] FATAL:  too many connections for role "x"`,
    enters(2, "a", "003"),
    leaves(2, "004"),
  ].join("\n");
  const r = connectionPeak(logText);
  assert.equal(r.pico, 1);
  assert.equal(r.abiertasAlFinal, 0);
});

test("accepts the time Docker puts before each line and the lines that are not about connections", () => {
  const logText = [
    `2031-01-02T03:04:05.000000000Z ${enters(7, "x", "001")}`,
    `2031-01-02T03:04:05.100000000Z ${T}002 UTC [1] LOG:  checkpoint complete`,
    `2031-01-02T03:04:05.200000000Z ${leaves(7, "003")}`,
  ].join("\n");
  assert.equal(connectionPeak(logText).pico, 1);
  assert.equal(connectionPeak("").pico, 0);
});
