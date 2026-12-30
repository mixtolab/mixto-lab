import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appleAccount, machOFiles, notarize, signApp } from "./apple.mjs";

let folder;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "mixto-apple-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const put = (name, content) => {
  const file = join(folder, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
};
const MACH_O = Buffer.from("cffaedfe00000000", "hex");

const WHOLE = {
  MAC_SIGNING_IDENTITY: "Developer ID Application: Someone",
  MAC_NOTARY_KEY_FILE: "/key.p8",
  MAC_NOTARY_KEY_ID: "KEY",
  MAC_NOTARY_ISSUER: "ISSUER",
};

describe("the account of Apple", () => {
  it("is not there with nothing set, or set to nothing, as a missing secret arrives", () => {
    expect(appleAccount({})).toBeNull();
    expect(appleAccount(Object.fromEntries(Object.keys(WHOLE).map((n) => [n, ""])))).toBeNull();
  });

  it("is refused by halves, and names what is missing", () => {
    expect(() => appleAccount({ ...WHOLE, MAC_NOTARY_KEY_ID: "" })).toThrow(/MAC_NOTARY_KEY_ID$/);
  });

  it("is read whole", () => {
    expect(appleAccount(WHOLE)).toEqual({
      identity: "Developer ID Application: Someone",
      keyFile: "/key.p8",
      keyId: "KEY",
      issuer: "ISSUER",
    });
  });
});

describe("what has to be signed", () => {
  it("is found by what it is and not by its name, the deepest first, and links are left out", () => {
    const top = put("program", MACH_O);
    const module = put("a/b/native.node", MACH_O);
    const library = put("a/library.dylib", MACH_O);
    put("a/pretends.dylib", "text");
    put("a/empty", "");
    symlinkSync(library, join(folder, "a", "link.dylib"));
    symlinkSync(join(folder, "a"), join(folder, "linked-folder"));
    expect(machOFiles(folder)).toEqual([module, library, top]);
  });
});

describe("notarizing", () => {
  const account = appleAccount(WHOLE);
  const apple = (status) => {
    const calls = [];
    const execute = (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === "submit") return JSON.stringify({ id: "42", status });
      return args[1] === "log" ? "node: the signature has no timestamp" : "";
    };
    return { calls, execute };
  };

  it("sends an app zipped and attaches the answer to the app", () => {
    const { calls, execute } = apple("Accepted");
    notarize("/x/Mixto Lab.app", account, execute);
    expect(calls.map(([command, first]) => [command, first])).toEqual([
      ["ditto", "-c"],
      ["xcrun", "notarytool"],
      ["xcrun", "stapler"],
    ]);
    expect(basename(calls[1][3])).toBe("app.zip");
    expect(calls[2].at(-1)).toBe("/x/Mixto Lab.app");
  });

  it("sends a disk image as it is", () => {
    const { calls, execute } = apple("Accepted");
    notarize("/x/mixto.dmg", account, execute);
    expect(calls[0][3]).toBe("/x/mixto.dmg");
  });

  it.each(["Invalid", "Rejected", "In Progress"])(
    "with %s it stops and gives the reasons",
    (status) => {
      const { calls, execute } = apple(status);
      expect(() => notarize("/x/mixto.dmg", account, execute)).toThrow(/has no timestamp/);
      expect(calls.some((call) => call[1] === "stapler")).toBe(false);
    },
  );
});

describe("signing", () => {
  const app = () => join(folder, "Try.app");
  const signed = () => {
    const calls = [];
    signApp(app(), { identity: "Someone" }, (command, args) => {
      calls.push([command, ...args]);
      return command === "plutil" ? "try\n" : "";
    });
    return calls.filter(([command]) => command === "codesign");
  };
  beforeEach(() => {
    put("Try.app/Contents/MacOS/try", MACH_O);
    put("Try.app/Contents/Resources/runtime/node/bin/node", MACH_O);
    put("Try.app/Contents/Resources/runtime/postgres/bin/postgres", MACH_O);
    put("Try.app/Contents/Resources/runtime/postgres/lib/node", MACH_O);
  });

  it("goes from the inside out, with the app at the end, and then checks it", () => {
    const calls = signed();
    expect(calls.map((call) => relative(app(), call.at(-1)))).toEqual([
      "Contents/Resources/runtime/node/bin/node",
      "Contents/Resources/runtime/postgres/bin/postgres",
      "Contents/Resources/runtime/postgres/lib/node",
      "",
      "",
    ]);
    expect(calls.at(-1)).toContain("--verify");
  });

  it("asks of each one what Apple asks: the protected runtime and the time of the signature", () => {
    for (const call of signed().slice(0, -1)) {
      expect(call.join(" ")).toContain("--options runtime --timestamp --sign Someone");
    }
  });

  it("only lets Node compile while it runs, and not whatever is called the same", () => {
    const allowed = signed().filter((call) => call.includes("--entitlements"));
    expect(allowed.map((call) => relative(app(), call.at(-1)))).toEqual([
      "Contents/Resources/runtime/node/bin/node",
    ]);
    const file = allowed[0][allowed[0].indexOf("--entitlements") + 1];
    expect(readFileSync(file, "utf8").match(/<key>.*<\/key>/g)).toEqual([
      "<key>com.apple.security.cs.allow-jit</key>",
    ]);
  });
});
