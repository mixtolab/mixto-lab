import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  choosePort,
  freePort,
  googleClient,
  keepCopy,
  readSettings,
  saveSettings,
} from "./start.mjs";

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

describe("The Google client the app brings (ADR 0383)", () => {
  test("goes to the server with the names it reads", () => {
    writeFileSync(
      join(data, "google-client.json"),
      JSON.stringify({ id: "test.apps.googleusercontent.com", secret: "made-up" }),
    );
    expect(googleClient(data)).toEqual({
      GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "made-up",
    });
  });

  test("is optional: without it nothing of Google goes to the server", () => {
    expect(googleClient(data)).toEqual({});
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

describe("The copy of the database before an update changes it", () => {
  const database = () => join(data, "database");
  const write = (text) => {
    mkdirSync(join(database(), "base"), { recursive: true });
    writeFileSync(join(database(), "base", "1"), text);
  };
  const read = (copy) => readFileSync(join(copy, "base", "1"), "utf8");

  test("has what there was, and what comes later does not reach it", () => {
    write("before");
    const copy = keepCopy(data, "0002_two");
    write("after");
    expect(read(copy)).toBe("before");
  });

  test("is not replaced when the same change is tried again", () => {
    write("good");
    keepCopy(data, "0002_two");
    write("left halfway");
    expect(read(keepCopy(data, "0002_two"))).toBe("good");
  });

  test("a cut in the middle of making it does not leave half a copy as good", () => {
    write("whole");
    mkdirSync(join(data, "backups", "before-0002_two.new"), { recursive: true });
    expect(read(keepCopy(data, "0002_two"))).toBe("whole");
    expect(readdirSync(join(data, "backups"))).toEqual(["before-0002_two"]);
  });

  test("the last two are kept", () => {
    write("x");
    for (const change of ["0009_nine", "0010_ten", "0011_eleven"]) keepCopy(data, change);
    expect(readdirSync(join(data, "backups")).sort()).toEqual([
      "before-0010_ten",
      "before-0011_eleven",
    ]);
    expect(existsSync(database())).toBe(true);
  });
});
