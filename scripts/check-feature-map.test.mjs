import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reviewMap, SECTIONS } from "./check-feature-map.mjs";
import { reviewWalks } from "./check-page-walks.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FEATURES = ".claude/skills/verify-mixto/features";
const LIST_FILE = ".claude/skills/verify-mixto/unmapped.json";

const feature = (arrival, sections = SECTIONS) =>
  `# One\n\nWhat it is.\n\n${sections
    .map((s) => `## ${s}\n\n${s === "How to get there" ? arrival : "Something."}\n`)
    .join("\n")}`;

/** A fake repo that complies: two screens, one feature that covers them. */
const BASE = {
  "apps/web/src/app/(public)/login/page.tsx": "",
  "apps/web/src/app/w/[slug]/page.tsx": "",
  "apps/web/messages/es.json": '{"a":{"b":"Entrar"}}',
  "apps/web/messages/en.json": '{"a":{"b":"Sign in"}}',
  ".claude/skills/verify-mixto/SKILL.md": "Quotes `@a.b`; ana@example.test is not a key.\n",
  [LIST_FILE]: '{ "sinFuncion": {} }',
  [`${FEATURES}/README.md`]: "- [One](one.md)\n",
  [`${FEATURES}/one.md`]: feature("`screen:/login` and `screen:/w/[slug]`."),
};

/** Reviews the fake repo with `changes` on top; a null value removes the file. */
function review(changes = {}) {
  const root = mkdtempSync(join(tmpdir(), "mixto-map-"));
  try {
    for (const [filePath, text] of Object.entries({ ...BASE, ...changes })) {
      if (text === null) continue;
      mkdirSync(dirname(join(root, filePath)), { recursive: true });
      writeFileSync(join(root, filePath), text);
    }
    return reviewMap(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function isRed(changes, reason) {
  const { problems } = review(changes);
  assert.equal(problems.length >= 1, true, "a red was expected");
  assert.match(problems.join("\n"), reason);
}

test("the fake repo that complies is green", () => {
  assert.deepEqual(review(), { looked: { screens: 2, features: 1, keys: 1 }, problems: [] });
});

test("a screen without a map is red, and it says which", () => {
  const { problems } = review({ "apps/web/src/app/account/page.tsx": "" });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /account\/page\.tsx:1: `\/account` is in no feature/);
});

test("naming the screen outside «How to get there» does not cover it", () => {
  isRed(
    {
      [`${FEATURES}/one.md`]: `${feature("`screen:/login`.")}\nAnd \`screen:/w/[slug]\`.\n`,
    },
    /`\/w\/\[slug\]` is in no feature/,
  );
});

test("a map that names a deleted screen is red", () => {
  const { problems } = review({ "apps/web/src/app/(public)/login/page.tsx": null });
  assert.deepEqual(problems, [
    `${FEATURES}/one.md:11: \`screen:/login\` is not any screen of the app`,
  ]);
});

for (const missing of SECTIONS) {
  test(`a file without «${missing}» is red`, () => {
    const arrival = "`screen:/login` and `screen:/w/[slug]`.";
    isRed(
      {
        [`${FEATURES}/one.md`]: feature(
          arrival,
          SECTIONS.filter((s) => s !== missing),
        ),
      },
      /its sections have to be/,
    );
  });
}

test("sections in another order, empty or only inside a code block are red", () => {
  const arrival = "`screen:/login` and `screen:/w/[slug]`.";
  isRed({ [`${FEATURES}/one.md`]: feature(arrival, [...SECTIONS].reverse()) }, /in order/);
  isRed(
    {
      [`${FEATURES}/one.md`]: feature(arrival).replace(
        "## Pitfalls\n\nSomething.",
        "## Pitfalls\n",
      ),
    },
    /"Pitfalls" is empty/,
  );
  isRed(
    {
      [`${FEATURES}/one.md`]: feature(arrival).replace(
        "## Pitfalls\n\nSomething.",
        "```\n## Pitfalls\n```",
      ),
    },
    /its sections have to be/,
  );
});

test("without a title, or with an index that does not match, it is red", () => {
  isRed(
    { [`${FEATURES}/one.md`]: BASE[`${FEATURES}/one.md`].replace("# One\n", "") },
    /it is missing the title/,
  );
  isRed({ [`${FEATURES}/README.md`]: "Nothing.\n" }, /one\.md:1: it is not in the index/);
  isRed(
    { [`${FEATURES}/README.md`]: "[One](one.md) [Two](two.md)\n" },
    /it links `two\.md`, which does not exist/,
  );
  isRed({ [`${FEATURES}/README.md`]: null }, /the map's index is missing/);
});

test("a key that is not in both languages is red", () => {
  isRed({ "apps/web/messages/en.json": '{"a":{}}' }, /`@a\.b` is not a text of .*en\.json/);
  isRed(
    { [`${FEATURES}/one.md`]: `${BASE[`${FEATURES}/one.md`]}\n"nombre=@a.c{x=1}"\n` },
    /`@a\.c` is not a text of .*es\.json/,
  );
  // A group of keys is not a text.
  isRed({ ".claude/skills/verify-mixto/SKILL.md": "@a.b.c\n" }, /`@a\.b\.c` is not a text/);
});

test("an exception counts with its reason; an old, extra or reasonless one is red", () => {
  const uncovered = { "apps/web/src/app/account/page.tsx": "" };
  assert.deepEqual(
    review({ ...uncovered, [LIST_FILE]: '{"sinFuncion":{"/account":"a reason"}}' }).problems,
    [],
  );
  isRed({ ...uncovered, [LIST_FILE]: '{"sinFuncion":{"/account":" "}}' }, /each screen with its/);
  isRed({ [LIST_FILE]: '{"sinFuncion":{"/nothing":"r"}}' }, /is not any screen: remove it/);
  isRed({ [LIST_FILE]: '{"sinFuncion":{"/login":"r"}}' }, /is already in the map: remove it/);
});

test("what cannot be looked at is red", () => {
  isRed({ [LIST_FILE]: "{" }, /unmapped\.json:1: it is not JSON/);
  isRed({ [LIST_FILE]: "[]" }, /it has to be/);
  isRed({ [LIST_FILE]: null }, /could not be read/);
  isRed({ "apps/web/messages/es.json": "no" }, /es\.json:1: it is not JSON/);
  isRed({ ".claude/skills/verify-mixto/SKILL.md": null }, /could not be read/);
  isRed(
    { [`${FEATURES}/one.md`]: `${BASE[`${FEATURES}/one.md`]}\n\`\`\`\n` },
    /unclosed code block/,
  );
  // A «file» of the map that cannot be read: it is a folder.
  isRed({ [`${FEATURES}/broken.md/inside`]: "" }, /could not be read/);
  isRed({ [`${FEATURES}/one.md`]: null, [`${FEATURES}/README.md`]: "" }, /no feature was found/);
  isRed(
    {
      "apps/web/src/app/(public)/login/page.tsx": null,
      "apps/web/src/app/w/[slug]/page.tsx": null,
      "apps/web/src/app/x.ts": "",
    },
    /no screen was found/,
  );
});

test("the repo's map is up to date", () => {
  const { looked, problems } = reviewMap(ROOT);
  assert.deepEqual(problems, []);
  assert.equal(looked.features > 0 && looked.keys > 0, true);
});

test("counts the same screens as the walks check", () => {
  assert.equal(reviewMap(ROOT).looked.screens, reviewWalks(ROOT).looked.screens);
});
