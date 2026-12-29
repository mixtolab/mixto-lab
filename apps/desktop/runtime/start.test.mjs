import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { choosePort, freePort, readSettings, saveSettings } from "./start.mjs";

let data;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "mixto-desktop-"));
});
afterEach(() => rmSync(data, { recursive: true, force: true }));

describe("The secrets of the installation on this computer", () => {
  test("are made once and are the same the next time", () => {
    const first = readSettings(data);
    expect(readSettings(data)).toEqual(first);
    for (const secret of ["databasePassword", "authSecret", "tickSecret", "masterKey"]) {
      expect(first[secret].length, secret).toBeGreaterThanOrEqual(40);
    }
  });

  test("two installations do not share any", () => {
    const other = mkdtempSync(join(tmpdir(), "mixto-desktop-"));
    try {
      const [a, b] = [readSettings(data), readSettings(other)];
      for (const name of Object.keys(a)) expect(a[name], name).not.toBe(b[name]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("only their owner reads the file", () => {
    saveSettings(data, readSettings(data));
    expect(statSync(join(data, "settings.json")).mode & 0o777).toBe(0o600);
  });

  test("are not made again over a database that already exists", () => {
    mkdirSync(join(data, "database"));
    expect(() => readSettings(data)).toThrow(/settings\.json is missing/);
  });
});

describe("The address on this computer", () => {
  test("is the one of the last time if it is free", async () => {
    const previous = await freePort();
    expect(await choosePort(previous)).toBe(previous);
  });

  test("is another one if someone took it", async () => {
    const other = createServer();
    await new Promise((done) => other.listen(0, "127.0.0.1", done));
    try {
      const taken = other.address().port;
      const chosen = await choosePort(taken);
      expect(chosen).not.toBe(taken);
      expect(chosen).toBeGreaterThan(0);
    } finally {
      await new Promise((done) => other.close(done));
    }
  });
});
