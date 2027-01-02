// Every screen of the app has a walk that opens it, also with a phone's width
// (class K4, ADR 0140).
//
// Usage: node scripts/check-page-walks.mjs
// A screen is a `page.tsx` of `apps/web/src/app`. A walk opens it if a `*.spec.ts` of
// `apps/web/e2e` navigates to its address or checks it (`goto`, `waitForURL`, `toHaveURL`), in the
// same file or in a function it calls. The address is read from what is written: text, template,
// regular expression or a constant of the walks; what is not known before running stands for
// any segment, and an address that belongs to another, more precise screen does not count. What happens
// on a phone is what happens where a `test.use({ viewport })` or a `setViewportSize` of width
// `PHONE_WIDTH` or less is in effect.
// The exceptions, with their reason, go in `apps/web/e2e/sin-recorrido.json`. It also goes red if it
// cannot look (K14): there are no screens or walks, a file cannot be read or its braces do not match, a
// width is not a written number, or the list of exceptions cannot be understood.
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { calledDirectly } from "../deploy/direct-call.mjs";
import { regexEnd, withoutComments } from "./check-advisory-locks.mjs";

const APP = "apps/web/src/app";
const E2E = "apps/web/e2e";
const LIST_FILE = `${E2E}/sin-recorrido.json`;
const PHONE_WIDTH = 480;
const CLASSES = ["sinRecorrido", "sinTelefono"];
/** What is not known before running: a variable inside a template. */
const ANY = "¤";

/**
 * The same text, with the inside of strings, templates and regular expressions blanked: that way
 * the braces, the parentheses and the names left are code's.
 */
export function codeOnly(text) {
  const output = [...text];
  const mask = (from, until) => {
    for (let k = from; k < until; k += 1) if (output[k] !== "\n") output[k] = " ";
  };
  /** Returns where the code that starts at `i` ends: the end or the `}` that closes a `${`. */
  const code = (i, inTemplate) => {
    let opened = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < text.length && text[j] !== c && text[j] !== "\n") {
          j += text[j] === "\\" ? 2 : 1;
        }
        mask(i + 1, j);
        i = j + 1;
        continue;
      }
      if (c === "`") {
        const end = template(i + 1);
        mask(i + 1, end);
        i = end + 1;
        continue;
      }
      if (c === "/") {
        const end = regexEnd(text, i, text.slice(Math.max(0, i - 40), i));
        if (end !== -1) {
          mask(i + 1, end);
          i = end + 1;
          continue;
        }
      }
      if (c === "{") opened += 1;
      if (c === "}") {
        if (inTemplate && opened === 0) return i;
        opened -= 1;
      }
      i += 1;
    }
    return i;
  };
  const template = (i) => {
    while (i < text.length && text[i] !== "`") {
      if (text[i] === "\\") i += 2;
      else if (text[i] === "$" && text[i + 1] === "{") i = code(i + 2, true) + 1;
      else i += 1;
    }
    return i;
  };
  code(0, false);
  return output.join("");
}

const PAIR = { "}": "{", ")": "(", "]": "[" };

/** The `{…}` blocks of blanked code, or null if braces and parentheses do not match. */
function blocksOf(masked) {
  const openOnes = [];
  const blocks = [];
  for (let i = 0; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === "{" || c === "(" || c === "[") openOnes.push([c, i]);
    else if (c in PAIR) {
      const [opens, from] = openOnes.pop() ?? [];
      if (opens !== PAIR[c]) return null;
      if (c === "}") blocks.push([from, i]);
    }
  }
  return openOnes.length === 0 ? blocks : null;
}

/** The end of the smallest block that contains `i`, or the file's. */
function blockOf(blocks, i, length) {
  let best = [0, length];
  for (const [a, b] of blocks) {
    if (a < i && i < b && b - a < best[1] - best[0]) best = [a, b];
  }
  return best;
}

/**
 * The body block of the function that starts at `from`: the first one that opens after closing
 * its parameters and outside the `<…>` of what it returns.
 */
function functionBody(masked, blocks, from) {
  let depth = 0;
  let closes = masked.indexOf("(", from);
  for (; closes < masked.length; closes += 1) {
    if (masked[closes] === "(") depth += 1;
    if (masked[closes] === ")") depth -= 1;
    if (depth === 0) break;
  }
  const howMany = (text, sign) => text.split(sign).length - 1;
  return blocks
    .filter(([a]) => a > closes)
    .sort((x, y) => x[0] - y[0])
    .find(([a]) => {
      const before = masked.slice(closes, a).replaceAll("=>", "");
      return howMany(before, "<") === howMany(before, ">");
    });
}

/** The first argument of the call whose `(` is at `open`. */
function firstArgument(moduleName, opens) {
  let depth = 0;
  for (let i = opens; i < moduleName.masked.length; i += 1) {
    const c = moduleName.masked[i];
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) depth -= 1;
    if (depth === 0 || (depth === 1 && c === ","))
      return moduleName.text.slice(opens + 1, i).trim();
  }
  return "";
}

/**
 * The widths of a window, if they can be read: the number that is written, or those of the list of the loop that goes
 * through them (`for (const width of [1280, 390])`), which opens its screens with each one.
 */
function widthsOf(masked, blocks, index, inside) {
  const number = /\bwidth:\s*(\d+)\b/.exec(inside)?.[1];
  if (number !== undefined) return [Number(number)];
  const name =
    /\bwidth:\s*(\w+)\s*[,}]/.exec(inside)?.[1] ?? /[{,]\s*(width)\s*[,}]/.exec(inside)?.[1];
  for (const [a, b] of blocks) {
    if (a > index || index > b) continue;
    const loop = /\bfor\s*\(\s*const\s+(\w+)\s+of\s*\[([\d\s,]+)\]\s*\)\s*$/.exec(
      masked.slice(0, a),
    );
    if (loop !== null && loop[1] === name)
      return loop[2]
        .split(",")
        .filter((one) => one.trim())
        .map(Number);
  }
  return [];
}

/** A module of the walks: its blocks, widths, navigations, functions and constants. */
export function readModule(filePath, original) {
  const text = withoutComments(original, false);
  const masked = codeOnly(text);
  const problems = [];
  const line = (i) => text.slice(0, i).split("\n").length;
  const blocks = blocksOf(masked);
  if (blocks === null) {
    problems.push(`${filePath}:1: cannot be read: its braces and parentheses do not match`);
    return { filePath, problems };
  }
  const moduleName = { filePath, text, masked, problems, line };

  // Stretches with a width set: `[from, to, isPhone]`.
  const widths = [];
  for (const m of masked.matchAll(/\b(test\.use|setViewportSize)\s*\(/g)) {
    const opens = m.index + m[0].length - 1;
    const inside = firstArgument(moduleName, opens);
    const isUse = m[1] === "test.use";
    if (isUse && /\.\.\.|\bdevices\b|\bisMobile\b/.test(inside)) {
      problems.push(`${filePath}:${line(m.index)}: \`test.use\` with a device that cannot be read`);
      continue;
    }
    if (isUse && !/\bviewport\b/.test(inside)) continue;
    const sizes = widthsOf(masked, blocks, m.index, inside);
    if (sizes.length === 0) {
      problems.push(`${filePath}:${line(m.index)}: the window's width is not a written number`);
      continue;
    }
    const [from, until] = blockOf(blocks, m.index, text.length);
    widths.push([isUse ? from : m.index, until, sizes.some((one) => one <= PHONE_WIDTH)]);
  }
  // The stretch that starts further in wins: the last width set before `i`.
  moduleName.onPhone = (i) =>
    widths
      .filter(([a, b]) => a <= i && i <= b)
      .sort((x, y) => x[0] - y[0])
      .at(-1)?.[2] ?? false;

  moduleName.navigations = [];
  for (const m of masked.matchAll(/\.(goto|waitForURL|toHaveURL)\s*\(/g)) {
    if (/\.not\s*$/.test(masked.slice(0, m.index))) continue;
    const argument = firstArgument(moduleName, m.index + m[0].length - 1);
    moduleName.navigations.push({ index: m.index, shape: m[1], argument });
  }

  moduleName.features = new Map();
  for (const m of masked.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)/gm)) {
    const body = functionBody(masked, blocks, m.index);
    if (body) moduleName.features.set(m[1], body);
  }

  moduleName.constants = new Map();
  for (const m of text.matchAll(/\bconst\s+(\w+)\s*=\s*(`[^`]*`|"[^"\n]*")\s*;/g)) {
    moduleName.constants.set(m[1], m[2].slice(1, -1));
  }

  moduleName.imported = new Map();
  for (const m of text.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*"(\.[^"]*)"/g)) {
    const destination = `${posix.join(posix.dirname(filePath), m[2])}.ts`;
    for (const part of m[1].split(",")) {
      const [name, alias] = part.trim().split(/\s+as\s+/);
      if (name) moduleName.imported.set(alias ?? name, { destination, name });
    }
  }
  return moduleName;
}

/** Replaces each `${…}` with the value of the constant it names, or with `ANY`. */
function resolve(template, moduleName, modules, depth = 0) {
  return template.replace(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, (_, inside) => {
    const value = depth < 5 ? constant(inside.trim(), moduleName, modules) : null;
    return value === null ? ANY : resolve(value.text, value.moduleName, modules, depth + 1);
  });
}

function constant(name, moduleName, modules) {
  if (moduleName.constants.has(name)) return { text: moduleName.constants.get(name), moduleName };
  const importedModule = moduleName.imported.get(name);
  const other = importedModule && modules.get(importedModule.destination);
  return other ? constant(importedModule.name, other, modules) : null;
}

/**
 * Which addresses a navigation says: `(sample) => boolean`, or null if it cannot be read (a
 * variable or a function: it does not count as a visit).
 */
function reader({ shape, argument }, moduleName, modules) {
  // Inside a class a backslash only escapes. Read also as a plain character, each one could be taken
  // two ways, and the time doubled with them when the argument did not end as an expression.
  let regex = /^\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+)\/[a-z]*$/.exec(argument)?.[1];
  const added = /^new RegExp\(\s*(`[\s\S]*`|"[^"]*")\s*\)$/.exec(argument)?.[1];
  if (added !== undefined) {
    regex = resolve(added.slice(1, -1), moduleName, modules).replaceAll(ANY, "[^/?#]+");
  }
  if (regex !== undefined) {
    // It has to reach the end of the address: `/\/login/` does not open `/login/link`.
    const expression = new RegExp(regex);
    return {
      regex: (address) => {
        const m = expression.exec(address);
        return m !== null && m.index + m[0].length === address.length;
      },
    };
  }
  let text = /^(["`])([\s\S]*)\1$/.exec(argument)?.[2];
  if (text === undefined) {
    const value = constant(argument, moduleName, modules);
    if (value === null) return null;
    text = resolve(value.text, value.moduleName, modules);
  } else text = resolve(text, moduleName, modules);
  // In `waitForURL` and `toHaveURL` a `**` is a wildcard: it only counts at the start or at the end.
  if (shape !== "goto") text = text.replace(/^\*\*/, "").replace(/\*\*$/, "");
  // What comes before the first slash is the server.
  text = text.replace(/^(?:https?:\/\/[^/]*|¤)(?=\/)/, "").replace(/[?#].*$/s, "");
  if (!text.startsWith("/") || text.includes("*")) return null;
  return { route: text };
}

/** A screen's address: without `(…)` groups, with its segments. */
function segmentsOf(file) {
  return file
    .split("/")
    .slice(0, -1)
    .filter((s) => !/^\(.*\)$/.test(s));
}

const isVariable = (segment) => segment.startsWith("[");

/** The screen that serves a written path: the one with most fixed segments, as in Next. */
function screenOf(route, screens) {
  const parts = route.split("/").filter((s) => s !== "");
  const matching = screens.filter(
    ({ segments }) =>
      segments.length === parts.length && segments.every((s, i) => isVariable(s) || s === parts[i]),
  );
  const fixed = (p) => p.segments.map((s) => (isVariable(s) ? "0" : "1")).join("");
  return matching.sort((a, b) => fixed(b).localeCompare(fixed(a)))[0];
}

/** An example address of the screen, to try a regular expression on it. */
const sampleOf = ({ segments }) =>
  `http://app.test/${segments
    .map((s) =>
      s === "[slug]" ? "espacio" : isVariable(s) ? "0a1b2c3d-0000-4000-8000-00000000000f" : s,
    )
    .join("/")}`;

function openedBy(navigation, moduleName, modules, screens) {
  const readResult = reader(navigation, moduleName, modules);
  if (readResult === null) return [];
  if (readResult.regex) return screens.filter((p) => readResult.regex(sampleOf(p)));
  const screen = screenOf(readResult.route, screens);
  return screen ? [screen] : [];
}

/** A walk's visits: what it navigates itself and what the functions it calls do. */
function visitsOf(spec, modules, screens, visit) {
  for (const n of spec.navigations) {
    for (const p of openedBy(n, spec, modules, screens)) visit(p, spec.onPhone(n.index));
  }
  const seenViews = new Set();
  const follow = (moduleName, from, until, phoneFromOutside) => {
    for (const m of moduleName.masked.slice(from, until).matchAll(/(?<![.\w])(\w+)\s*\(/g)) {
      if (/function\s+$/.test(moduleName.masked.slice(0, from + m.index))) continue;
      const importedModule = moduleName.imported.get(m[1]);
      const destination = importedModule ? modules.get(importedModule.destination) : moduleName;
      const name = importedModule?.name ?? m[1];
      const body = destination?.features.get(name);
      if (!body) continue;
      const phone = phoneFromOutside || moduleName.onPhone(from + m.index);
      const key = `${destination.filePath} ${name} ${phone}`;
      if (seenViews.has(key)) continue;
      seenViews.add(key);
      for (const n of destination.navigations) {
        if (n.index < body[0] || n.index > body[1]) continue;
        for (const p of openedBy(n, destination, modules, screens)) {
          visit(p, phone || destination.onPhone(n.index));
        }
      }
      follow(destination, body[0], body[1], phone);
    }
  };
  follow(spec, 0, spec.masked.length, false);
}

function readExceptions(text, problems) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    problems.push(`${LIST_FILE}:1: not JSON: ${error.message}`);
    return null;
  }
  const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const ok =
    isObject(list) &&
    Object.keys(list).sort().join() === [...CLASSES].sort().join() &&
    CLASSES.every(
      (c) =>
        isObject(list[c]) &&
        Object.values(list[c]).every((r) => typeof r === "string" && r.trim() !== ""),
    );
  if (!ok) {
    problems.push(
      `${LIST_FILE}:1: has to be \`{ "sinRecorrido": {…}, "sinTelefono": {…} }\`, each screen with its reason`,
    );
    return null;
  }
  return list;
}

/** What was looked at in the repo at `root` and its problems, one line for each. */
export function reviewWalks(root) {
  const problems = [];
  const looked = { screens: 0, walks: 0 };
  const list = (dir) =>
    readdirSync(join(root, dir), { recursive: true })
      .map((n) => n.split("\\").join("/"))
      .sort();
  const read = (filePath) => readFileSync(join(root, filePath), "utf8");
  let screens;
  let listText;
  const modules = new Map();
  try {
    screens = list(APP)
      .filter((n) => /(^|\/)page\.[jt]sx?$/.test(n))
      .map((n) => {
        const segments = segmentsOf(n);
        return { file: `${APP}/${n}`, segments, address: `/${segments.join("/")}` };
      });
    for (const name of list(E2E).filter((n) => n.endsWith(".ts"))) {
      const filePath = `${E2E}/${name}`;
      modules.set(filePath, readModule(filePath, read(filePath)));
    }
    listText = read(LIST_FILE);
  } catch (error) {
    return { looked, problems: [`${error.path ?? E2E}:1: could not be read: ${error.message}`] };
  }
  for (const moduleName of modules.values()) problems.push(...moduleName.problems);
  const specs = [...modules.values()].filter((m) => m.filePath.endsWith(".spec.ts"));
  looked.screens = screens.length;
  looked.walks = specs.length;
  if (screens.length === 0) problems.push(`${APP}:1: no screen was found`);
  if (specs.length === 0) problems.push(`${E2E}:1: no walk was found`);
  const exceptions = readExceptions(listText, problems);
  // With a module that cannot be read it is not known what it opens: that is said and not a list of misses.
  if (exceptions === null || [...modules.values()].some((m) => m.masked === undefined)) {
    return { looked, problems };
  }

  const opened = { sinRecorrido: new Set(), sinTelefono: new Set() };
  for (const spec of specs) {
    visitsOf(spec, modules, screens, (screen, phone) => {
      opened.sinRecorrido.add(screen.address);
      if (phone) opened.sinTelefono.add(screen.address);
    });
  }

  const addresses = new Set(screens.map((p) => p.address));
  const lineInList = (address) =>
    listText.slice(0, listText.indexOf(JSON.stringify(address))).split("\n").length;
  for (const sort of CLASSES) {
    for (const address of Object.keys(exceptions[sort])) {
      const where = `${LIST_FILE}:${lineInList(address)}`;
      if (!addresses.has(address)) {
        problems.push(`${where}: \`${address}\` is not a screen: take it out of ${sort}`);
      } else if (opened[sort].has(address)) {
        problems.push(`${where}: \`${address}\` already has a walk: take it out of ${sort}`);
      }
    }
  }
  for (const { file, address } of screens) {
    if (!opened.sinRecorrido.has(address)) {
      if (!(address in exceptions.sinRecorrido)) {
        problems.push(`${file}:1: no walk opens \`${address}\``);
      }
    } else if (!opened.sinTelefono.has(address) && !(address in exceptions.sinTelefono)) {
      problems.push(`${file}:1: no walk opens \`${address}\` at phone width`);
    }
  }
  return { looked, problems };
}

if (calledDirectly(import.meta.url)) {
  const { looked, problems } = reviewWalks(process.cwd());
  if (problems.length > 0) {
    console.error("Screens with no walk, or walks that cannot be read:");
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`Walks up to date: ${looked.screens} screens and ${looked.walks} walks.`);
}
