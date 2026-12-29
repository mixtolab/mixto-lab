// The feature map of the `verify-mixto` skill covers the app's screens and does not
// rot in silence (ADR 0148).
//
// Usage: node scripts/check-feature-map.mjs
// A screen is a `page.tsx` of `apps/web/src/app`. The map is one `.md` file per
// feature in `.claude/skills/verify-mixto/features/`, with a title and four fixed
// sections, in order and with something written; `README.md` is its index. A file covers the screens
// it names as `screen:/path`, between backticks, in "How to get there". It turns red if a
// screen is in none, if the map names one that does not exist, if a file is missing a
// section, if the index and the files do not match, or if the skill quotes a language key
// (`@a.b`) that is not a text of `es` and of `en`. The exceptions, with their reason, go in
// `unmapped.json`. It also turns red if it cannot look: there are no screens or features, a
// file cannot be read, a code block is not closed or a JSON cannot be understood.
//
// It does not look at whether the recipes work: that is only known by driving the app.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { calledDirectly } from "../deploy/direct-call.mjs";

const APP = "apps/web/src/app";
const SKILL = ".claude/skills/verify-mixto";
const FEATURES = `${SKILL}/features`;
const LIST_FILE = `${SKILL}/unmapped.json`;
const LANGUAGES = ["es", "en"].map((language) => `apps/web/messages/${language}.json`);
export const SECTIONS = ["What it covers", "How to get there", "How to drive it", "Pitfalls"];
const WITH_SCREENS = "How to get there";
const SCREEN = /`screen:([^`]*)`/g;
// A language key: `@` with at least one dot, with nothing stuck before it (an email is not one).
const MESSAGE_KEY = /(?<![\w.@/-])@([A-Za-z][\w-]*(?:\.[\w-]+)+)/g;

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** A file's title and `##` sections, without looking inside code blocks. */
export function readFeature(text) {
  const sections = [];
  let title = false;
  let fence = null;
  text.split("\n").forEach((line, i) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === null) fence = marker;
      else if (marker.startsWith(fence)) fence = null;
    } else if (fence === null) {
      if (/^# \S/.test(line)) title = true;
      const name = /^## (.*?)\s*$/.exec(line)?.[1];
      if (name !== undefined) {
        sections.push({ name, line: i + 1, body: [] });
        return;
      }
    }
    sections.at(-1)?.body.push(line);
  });
  return { title, sections, unclosed: fence !== null };
}

function screenOf(file) {
  const segments = file
    .split("/")
    .slice(0, -1)
    .filter((s) => !/^\(.*\)$/.test(s));
  return `/${segments.join("/")}`;
}

function isText(messages, key) {
  let node = messages;
  for (const part of key.split(".")) {
    node = typeof node === "object" && node !== null && Object.hasOwn(node, part) && node[part];
  }
  return typeof node === "string";
}

/** What was looked at in the repo at `root` and its problems, one line for each. */
export function reviewMap(root) {
  const problems = [];
  const looked = { screens: 0, features: 0, keys: 0 };
  const list = (dir, options) => readdirSync(join(root, dir), options).map(String).sort();
  const read = (filePath) => readFileSync(join(root, filePath), "utf8");
  let screens;
  let files;
  const texts = new Map();
  try {
    screens = list(APP, { recursive: true })
      .map((n) => n.split("\\").join("/"))
      .filter((n) => /(^|\/)page\.[jt]sx?$/.test(n))
      .map((n) => ({ file: `${APP}/${n}`, address: screenOf(n) }));
    files = list(FEATURES).filter((n) => n.endsWith(".md"));
    for (const filePath of [`${SKILL}/SKILL.md`, LIST_FILE, ...LANGUAGES])
      texts.set(filePath, read(filePath));
    for (const n of files) texts.set(`${FEATURES}/${n}`, read(`${FEATURES}/${n}`));
  } catch (error) {
    return {
      looked,
      problems: [`${error.path ?? SKILL}:1: could not be read: ${error.message}`],
    };
  }
  const features = files.filter((n) => n !== "README.md");
  looked.screens = screens.length;
  looked.features = features.length;
  if (screens.length === 0) problems.push(`${APP}:1: no screen was found`);
  if (features.length === 0) problems.push(`${FEATURES}:1: no feature was found`);

  const json = (filePath) => {
    try {
      return JSON.parse(texts.get(filePath));
    } catch (error) {
      problems.push(`${filePath}:1: it is not JSON: ${error.message}`);
      return null;
    }
  };
  const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  let exceptions = json(LIST_FILE);
  if (
    exceptions !== null &&
    !(
      isObject(exceptions) &&
      Object.keys(exceptions).join() === "sinFuncion" &&
      isObject(exceptions.sinFuncion) &&
      Object.values(exceptions.sinFuncion).every((r) => typeof r === "string" && r.trim() !== "")
    )
  ) {
    problems.push(
      `${LIST_FILE}:1: it has to be \`{ "sinFuncion": {…} }\`, each screen with its reason`,
    );
    exceptions = null;
  }

  // The index and the files say the same.
  const index = texts.get(`${FEATURES}/README.md`);
  if (index === undefined) problems.push(`${FEATURES}/README.md:1: the map's index is missing`);
  else {
    const links = [...index.matchAll(/\]\((?:\.\/)?([\w-]+\.md)(?:#[^)]*)?\)/g)];
    for (const m of links) {
      if (!features.includes(m[1])) {
        problems.push(
          `${FEATURES}/README.md:${lineOf(index, m.index)}: it links \`${m[1]}\`, which does not exist`,
        );
      }
    }
    for (const name of features) {
      if (!links.some((m) => m[1] === name)) {
        problems.push(`${FEATURES}/${name}:1: it is not in the index (\`README.md\`)`);
      }
    }
  }

  const existing = new Set(screens.map((p) => p.address));
  const covered = new Set();
  for (const name of features) {
    const filePath = `${FEATURES}/${name}`;
    const text = texts.get(filePath);
    const { title, sections, unclosed } = readFeature(text);
    if (unclosed) problems.push(`${filePath}:1: it has an unclosed code block`);
    if (!title) problems.push(`${filePath}:1: it is missing the title (\`# …\`)`);
    if (sections.map((s) => s.name).join("\n") !== SECTIONS.join("\n")) {
      problems.push(
        `${filePath}:1: its sections have to be, in order: ${SECTIONS.join(", ")} (it has: ${
          sections.map((s) => s.name).join(", ") || "none"
        })`,
      );
    }
    for (const s of sections) {
      if (s.body.join("").trim() === "") {
        problems.push(`${filePath}:${s.line}: the section "${s.name}" is empty`);
      }
    }
    const arrival = sections.filter((s) => s.name === WITH_SCREENS);
    for (const s of arrival) {
      for (const m of s.body.join("\n").matchAll(SCREEN)) covered.add(m[1]);
    }
    for (const m of text.matchAll(SCREEN)) {
      if (!existing.has(m[1])) {
        problems.push(
          `${filePath}:${lineOf(text, m.index)}: \`screen:${m[1]}\` is not any screen of the app`,
        );
      }
    }
  }

  const languages = LANGUAGES.map((filePath) => [filePath, json(filePath)]);
  for (const [filePath, text] of texts) {
    if (!filePath.endsWith(".md")) continue;
    for (const m of text.matchAll(MESSAGE_KEY)) {
      looked.keys += 1;
      for (const [language, messages] of languages) {
        if (messages !== null && !isText(messages, m[1])) {
          problems.push(
            `${filePath}:${lineOf(text, m.index)}: \`@${m[1]}\` is not a text of ${language}`,
          );
        }
      }
    }
  }

  if (exceptions === null) return { looked, problems };
  const listSource = texts.get(LIST_FILE);
  for (const address of Object.keys(exceptions.sinFuncion)) {
    const where = `${LIST_FILE}:${lineOf(listSource, listSource.indexOf(JSON.stringify(address)))}`;
    if (!existing.has(address)) {
      problems.push(`${where}: \`${address}\` is not any screen: remove it`);
    } else if (covered.has(address)) {
      problems.push(`${where}: \`${address}\` is already in the map: remove it`);
    }
  }
  for (const { file, address } of screens) {
    if (!covered.has(address) && !Object.hasOwn(exceptions.sinFuncion, address)) {
      problems.push(
        `${file}:1: \`${address}\` is in no feature of the map: name it as \`screen:${address}\` in "${WITH_SCREENS}" of a file of ${FEATURES}/`,
      );
    }
  }
  return { looked, problems };
}

if (calledDirectly(import.meta.url)) {
  const { looked, problems } = reviewMap(fileURLToPath(new URL("..", import.meta.url)));
  for (const p of problems) console.error(p);
  if (problems.length > 0) process.exit(1);
  console.log(
    `Map up to date: ${looked.screens} screens, ${looked.features} features and ${looked.keys} keys quoted.`,
  );
}
