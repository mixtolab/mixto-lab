// The PR's declarations (ADR 0119). The PR writes no figures: it copies the lines the gate prints and
// writes only the reason. A text in a PR's body is data: it is read with a fixed expression and never
// executed.

export const KINDS = [
  "cambia-conducta",
  "cambia-conducta-archivo",
  "quita",
  "quita-archivo",
  "afloja",
  "supresion",
  "config",
  "igual-con-main",
  "igual-con-main-archivo",
  "contra-si-misma",
  "reloj",
  "falla-con-carga",
  "falla-con-carga-archivo",
  "puerto",
  "residuo",
];

/** The kinds that can be declared for a whole file, without naming each test. */
const PER_FILE = {
  "cambia-conducta": "cambia-conducta-archivo",
  quita: "quita-archivo",
  "igual-con-main": "igual-con-main-archivo",
  "falla-con-carga": "falla-con-carga-archivo",
};

/** Groups failures by file: more than three in one are declared through the whole file. */
export function findingsByFile(items, testKind, fileKind, text) {
  const perFile = new Map();
  for (const item of items) {
    const list = perFile.get(item.file) ?? [];
    list.push(item);
    perFile.set(item.file, list);
  }
  const findings = [];
  for (const [file, list] of perFile) {
    if (list.length > 3) {
      findings.push({
        kind: fileKind,
        key: file,
        file,
        message:
          `${text} in ${file}: ${list.length} tests (the first: ${list[0].name})` +
          (list[0].where ? `\n      ${list.map((i) => i.where).join("\n      ")}` : ""),
      });
    } else {
      for (const item of list) {
        findings.push({
          kind: testKind,
          key: item.id,
          file,
          message: `${text}: ${item.id}${item.message ? `\n      ${item.message.split("\n")[0]}` : ""}`,
        });
      }
    }
  }
  return findings;
}

/**
 * A failure with the machine loaded may not repeat. Its declaration is not left "unused" because this
 * time the test passed: it is enough that what it names has run under load. Marks those declarations
 * as used and returns them. `ran` holds the identifiers of the tests and the paths of the files that
 * ran under load.
 */
export function useUnderLoadOnes(declarations, ran) {
  const cleanKeys = {
    "falla-con-carga": new Set([...ran.tests].map(cleanKey)),
    "falla-con-carga-archivo": new Set([...ran.files].map(cleanKey)),
  };
  const used = declarations.filter((d) => cleanKeys[d.kind]?.has(d.key));
  for (const d of used) d.used = true;
  return used;
}

const MIN_RATIONALE = 8;
const BLOCK = /```compuerta[^\n]*\n([\s\S]*?)```/g;
/** A line that opens a block: the mark at the start, not mentioned in the middle of a sentence. */
const OPENING = /^[ \t]*```compuerta/gm;

/** A test's name can carry " | ": it is written " ¦ " so as not to confuse it with the reason. */
export function cleanKey(key) {
  return key.replaceAll(" | ", " ¦ ");
}

/** The line that is pasted into the PR, without the reason. */
export function lineToPaste(kind, key) {
  return `${kind}: ${cleanKey(key)} | `;
}

/** Reads the `compuerta` blocks of a text. Returns the declarations and the errors of form. */
export function readDeclarations(text) {
  const declarations = [];
  const errors = [];
  const blocks = [...(text ?? "").matchAll(BLOCK)];
  // A block that is opened and not closed cannot be read: it is not the same as declaring nothing.
  for (const opening of (text ?? "").matchAll(OPENING)) {
    const readResult = blocks.some(
      (b) => opening.index < b.index + b[0].length && opening.index + opening[0].length > b.index,
    );
    if (!readResult) {
      const line = text.slice(0, opening.index).split("\n").length;
      errors.push(`A compuerta block was left unclosed (line ${line} of the description)`);
    }
  }
  for (const block of blocks) {
    for (const rawLine of block[1].split("\n")) {
      const line = rawLine.trim();
      if (line === "" || line.startsWith("#")) continue;
      const match = /^([a-z-]+):\s+(.+?)\s+\|\s+(.*)$/.exec(line);
      if (match === null) {
        errors.push(`Badly written declaration ("kind: key | reason" is expected): ${line}`);
        continue;
      }
      const [, kind, key, rationale] = match;
      if (!KINDS.includes(kind)) {
        errors.push(`Declaration of a kind that does not exist (${kind}): ${line}`);
        continue;
      }
      if (rationale.trim().length < MIN_RATIONALE) {
        errors.push(`Declaration with no reason (write why, on one line): ${line}`);
        continue;
      }
      declarations.push({ kind, key, rationale: rationale.trim(), used: false });
    }
  }
  return { declarations, errors };
}

/**
 * Crosses what the gate found with what the PR declared. Each declarable finding asks for an exact
 * line (or, for a test, that of its whole file). A declaration that corresponds to no finding is an
 * error: nothing is declared in advance and no leftovers of an earlier PR are kept.
 */
export function crossCheck(findings, declarations) {
  const reds = [];
  const declared = [];
  for (const finding of findings) {
    const key = cleanKey(finding.key);
    const exact = declarations.find((d) => d.kind === finding.kind && d.key === key);
    const perFileKind = PER_FILE[finding.kind];
    const perFile =
      perFileKind === undefined || finding.file === undefined
        ? undefined
        : declarations.find((d) => d.kind === perFileKind && d.key === cleanKey(finding.file));
    const declaration = exact ?? perFile;
    if (declaration === undefined) {
      reds.push(
        `${finding.message}\n    If it is on purpose, paste into the PR's body (compuerta block) and ` +
          `write the reason:\n      ${lineToPaste(finding.kind, finding.key)}<reason>`,
      );
    } else {
      declaration.used = true;
      declared.push({ finding, declaration });
    }
  }
  const unused = declarations
    .filter((d) => !d.used)
    .map((d) => `Unused declaration (it matches nothing the gate flagged): ${d.kind}: ${d.key}`);
  return { reds, declared, unused };
}
