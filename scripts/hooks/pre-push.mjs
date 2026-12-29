// Guard before pushing (ADR 0277): it cuts a `git push` if some commit or tag the target
// does not have yet carries an email that is not allowed in this clone.
//
// `scripts/install-authorship-guard.mjs` puts it there, copying this file to git's hooks
// folder: that way it also guards from a branch that does not carry it. That is why it imports nothing from the repo.
//
// git calls it with the target's name and the address it is going to push to, and passes on its input
// one line per reference: `<local ref> <local object> <remote ref> <remote object>`. Exiting with anything
// other than 0 cuts the push.
//
// What the target already has is asked to the target. What this clon remembers of it is no good: the
// same name may have pointed at another repo before, or fetch from one and push to another.
//
// No notice repeats an email: it says the commit and the field.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const NOTHING = /^0+$/;
const EMAIL = /([\p{L}\p{M}\p{N}._%+'-]*)@((?:[\p{L}\p{M}\p{N}-]+\.)+[\p{L}\p{M}]{2,})/gu;
// `name@1.2.3.patch` is a package, not an email.
const PACKAGE_REF = /@\d+\.\d+\.\d+[^@]*\.(patch|tgz)$/i;
// Domains nobody can register (RFC 2606 and 6761): an email there is made up.
const RESERVED_DOMAIN = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/;

const { correos, dominios } = JSON.parse(
  readFileSync(new URL("./allowed.json", import.meta.url), "utf8"),
);

/**
 * Without replacement objects: what is looked at is what really gets pushed. What git says on failing is
 * neither shown nor travels in the error, because it may carry the emails it had already read.
 */
function git(args, input = "") {
  try {
    return execFileSync("git", ["--no-replace-objects", "-c", "log.showSignature=false", ...args], {
      encoding: "utf8",
      input,
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ["pipe", "pipe", "ignore"],
      // A question for the password would leave the push waiting: with no answer everything is reviewed.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (error) {
    throw Object.assign(new Error(`git ${args[0]} failed`), { status: error.status });
  }
}

function allowed(email) {
  const written = email.trim().toLowerCase();
  const domain = written.slice(written.lastIndexOf("@") + 1);
  return correos.includes(written) || dominios.includes(domain) || RESERVED_DOMAIN.test(domain);
}

const inText = (text) =>
  [...text.matchAll(EMAIL)].every(([email]) => PACKAGE_REF.test(email) || allowed(email));

/**
 * Whether, on asking that address, git would ask another repo. The one the hook receives is already the
 * final one, but `git ls-remote` would change it again if it matches `url.<other>.insteadOf` or if it is
 * also the name of a remote.
 */
function wouldAskAnother(url) {
  if (git(["remote"]).split("\n").includes(url)) return true;
  let rules = "";
  try {
    rules = git(["config", "-z", "--get-regexp", "^url\\..*\\.insteadof$"]);
  } catch (error) {
    // With 1 it says there is no rule. With anything else it is not known: better not to ask.
    if (error.status !== 1) return true;
  }
  return rules
    .split("\0")
    .filter((rule) => rule.includes("\n"))
    .some((rule) => url.startsWith(rule.slice(rule.indexOf("\n") + 1)));
}

/** What the target says it has. If it does not answer, nothing: the whole history is reviewed, too much. */
function askRemote(url) {
  try {
    if (wouldAskAnother(url)) return [];
    const answer = git(["ls-remote", "--", url]);
    return answer.split("\n").flatMap((line) => line.split("\t")[0] || []);
  } catch {
    return [];
  }
}

/** Of those objects, the commits and tags this clone also has: it cannot follow the others. */
function present(objects) {
  if (objects.length === 0) return [];
  return git(["cat-file", "--batch-check"], `${objects.join("\n")}\n`)
    .split("\n")
    .filter((line) => /^\S+ (commit|tag) /.test(line))
    .map((line) => line.split(" ")[0]);
}

/** The problems of a reference's annotated tags, and the object they reach. */
function throughTags(object) {
  const problems = [];
  let current = object;
  while (git(["cat-file", "-t", current]).trim() === "tag") {
    const text = git(["cat-file", "tag", current]);
    const [, taggerName = "", tagger] = /^tagger (.*)<([^>]*)>/m.exec(text) ?? [];
    const message = text.slice(text.indexOf("\n\n"));
    const name = `tag ${current.slice(0, 12)}`;
    if (tagger !== undefined && !(allowed(tagger) && inText(taggerName))) {
      problems.push(`${name}: tagger`);
    }
    if (!inText(message)) problems.push(`${name}: message`);
    current = /^object ([0-9a-f]+)$/m.exec(text)?.[1] ?? "";
  }
  return { problems, object: current };
}

/** The problems of the commits reached from `object` and not from what the target has. */
function inCommits(object, published) {
  const out = git(
    ["log", "-z", "--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B", "--stdin"],
    `${[object, ...published.map((known) => `^${known}`)].join("\n")}\n`,
  );
  const fields = out === "" ? [] : out.split("\0");
  const problems = [];
  for (let i = 0; i + 5 < fields.length; i += 6) {
    const [commit, authorName, author, committerName, committer, message] = fields.slice(i, i + 6);
    const name = `commit ${commit.slice(0, 12)}`;
    if (!allowed(author) || !inText(authorName)) problems.push(`${name}: author`);
    if (!allowed(committer) || !inText(committerName)) problems.push(`${name}: committer`);
    if (!inText(message)) problems.push(`${name}: message`);
  }
  return problems;
}

function review(url, input) {
  // Deleting a branch pushes nothing.
  const refs = input
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.split(" "))
    .filter(([, pushed]) => !NOTHING.test(pushed));
  if (refs.length === 0) return [];
  const answered = refs.map(([, , , current]) => current).filter((object) => !NOTHING.test(object));
  const published = present([...new Set([...answered, ...askRemote(url)])]);
  return refs.flatMap(([, pushed]) => {
    const tags = throughTags(pushed);
    const isCommit = git(["cat-file", "-t", tags.object]).trim() === "commit";
    return [...tags.problems, ...(isCommit ? inCommits(tags.object, published) : [])];
  });
}

let problems = [];
try {
  problems = review(process.argv[3] ?? "", readFileSync(0, "utf8"));
} catch (error) {
  console.error(
    `Nothing was pushed: it could not be checked which emails go out (${error.message}).`,
  );
  process.exit(1);
}

if (problems.length > 0) {
  const unique = [...new Set(problems)];
  const shown = unique.slice(0, 20).map((p) => `  - ${p}`);
  if (unique.length > 20) shown.push(`  - and ${unique.length - 20} more`);
  console.error(
    [
      "Nothing was pushed: there are emails this clone does not let out (ADR 0277).",
      ...shown,
      "To see them: git log --format=fuller <commit>",
      "If the target already has those commits, run git fetch and push again.",
    ].join("\n"),
  );
  process.exit(1);
}
