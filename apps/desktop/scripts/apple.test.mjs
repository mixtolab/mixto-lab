import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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

// `codesign` is only on a Mac. "-" is the signature of this computer: no account is needed.
describe.runIf(process.platform === "darwin")("signing", () => {
  it("reaches every program inside with the protected runtime, and only Node may compile", () => {
    const app = join(folder, "Try.app");
    const inside = join(app, "Contents", "Resources", "runtime");
    const node = join(inside, "node", "bin", "node");
    const other = join(inside, "postgres", "bin", "postgres");
    for (const file of [join(app, "Contents", "MacOS", "try"), node, other]) {
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync("/usr/bin/true", file);
      chmodSync(file, 0o755);
    }
    put(
      "Try.app/Contents/Info.plist",
      `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>try</string><key>CFBundleIdentifier</key><string>test.try</string></dict></plist>`,
    );
    signApp(app, { identity: "-" });
    const shown = (file) =>
      execFileSync("sh", ["-c", 'codesign -d -vv --entitlements - "$1" 2>&1', "sh", file], {
        encoding: "utf8",
      });
    for (const file of [app, node, other]) expect(shown(file)).toMatch(/flags=\S*runtime/);
    expect(shown(node)).toContain("allow-jit");
    expect(shown(other)).not.toContain("allow-jit");
    expect(existsSync(join(app, "Contents", "_CodeSignature", "CodeResources"))).toBe(true);
  });
});
