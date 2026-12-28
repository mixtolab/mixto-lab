// Freno antes de subir (ADR 0277): corta un `git push` si algún commit o etiqueta que el destino
// todavía no tiene lleva un correo que no está permitido en este clon.
//
// Lo pone `scripts/instalar-freno-de-autoria.mjs`, que copia este archivo a la carpeta de ganchos de
// git: así frena también desde una rama que no lo trae. Por eso no importa nada del repo.
//
// git lo llama con el nombre del destino y la dirección a la que va a subir, y le pasa por la entrada
// una línea por referencia: `<ref local> <objeto local> <ref remota> <objeto remoto>`. Salir con otra
// cosa que 0 corta la subida.
//
// Lo que el destino ya tiene se le pregunta al destino. Lo que este clon recuerda de él no sirve: un
// mismo nombre pudo apuntar antes a otro repo, o bajar de uno y subir a otro.
//
// Ningún aviso repite un correo: dice el commit y el campo.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const NOTHING = /^0+$/;
const EMAIL = /([\p{L}\p{M}\p{N}._%+'-]*)@((?:[\p{L}\p{M}\p{N}-]+\.)+[\p{L}\p{M}]{2,})/gu;
// `nombre@1.2.3.patch` es un paquete, no un correo.
const PACKAGE_REF = /@\d+\.\d+\.\d+[^@]*\.(patch|tgz)$/i;
// Dominios que nadie puede registrar (RFC 2606 y 6761): un correo ahí es inventado.
const RESERVED_DOMAIN = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/;

const { correos, dominios } = JSON.parse(
  readFileSync(new URL("./permitidos.json", import.meta.url), "utf8"),
);

/**
 * Sin objetos de reemplazo: lo que se mira es lo que de verdad se sube. Lo que git diga al fallar no
 * se muestra ni viaja en el error, porque puede traer los correos que ya leyó.
 */
function git(args, input = "") {
  try {
    return execFileSync("git", ["--no-replace-objects", "-c", "log.showSignature=false", ...args], {
      encoding: "utf8",
      input,
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ["pipe", "pipe", "ignore"],
      // Una pregunta por la clave dejaría la subida esperando: sin respuesta se revisa todo.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (error) {
    throw Object.assign(new Error(`git ${args[0]} falló`), { status: error.status });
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
 * Si al preguntarle a esa dirección git le preguntaría a otro repo. La que recibe el gancho ya es la
 * definitiva, pero `git ls-remote` la cambiaría otra vez si calza con `url.<otra>.insteadOf` o si es
 * también el nombre de un destino.
 */
function wouldAskAnother(url) {
  if (git(["remote"]).split("\n").includes(url)) return true;
  let rules = "";
  try {
    rules = git(["config", "-z", "--get-regexp", "^url\\..*\\.insteadof$"]);
  } catch (error) {
    // Con 1 dice que no hay ninguna regla. Con otra cosa no se sabe: mejor no preguntar.
    if (error.status !== 1) return true;
  }
  return rules
    .split("\0")
    .filter((rule) => rule.includes("\n"))
    .some((rule) => url.startsWith(rule.slice(rule.indexOf("\n") + 1)));
}

/** Lo que el destino dice tener. Si no contesta, nada: se revisa toda la historia, de más. */
function askRemote(url) {
  try {
    if (wouldAskAnother(url)) return [];
    const answer = git(["ls-remote", "--", url]);
    return answer.split("\n").flatMap((line) => line.split("\t")[0] || []);
  } catch {
    return [];
  }
}

/** De esos objetos, los commits y etiquetas que este clon también tiene: los otros no puede seguirlos. */
function present(objects) {
  if (objects.length === 0) return [];
  return git(["cat-file", "--batch-check"], `${objects.join("\n")}\n`)
    .split("\n")
    .filter((line) => /^\S+ (commit|tag) /.test(line))
    .map((line) => line.split(" ")[0]);
}

/** Los problemas de las etiquetas anotadas de una referencia, y el objeto al que llegan. */
function throughTags(object) {
  const problems = [];
  let current = object;
  while (git(["cat-file", "-t", current]).trim() === "tag") {
    const text = git(["cat-file", "tag", current]);
    const [, taggerName = "", tagger] = /^tagger (.*)<([^>]*)>/m.exec(text) ?? [];
    const message = text.slice(text.indexOf("\n\n"));
    const name = `etiqueta ${current.slice(0, 12)}`;
    if (tagger !== undefined && !(allowed(tagger) && inText(taggerName))) {
      problems.push(`${name}: quien la puso`);
    }
    if (!inText(message)) problems.push(`${name}: mensaje`);
    current = /^object ([0-9a-f]+)$/m.exec(text)?.[1] ?? "";
  }
  return { problems, object: current };
}

/** Los problemas de los commits a los que se llega desde `object` y no desde lo que el destino tiene. */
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
    if (!allowed(author) || !inText(authorName)) problems.push(`${name}: autor`);
    if (!allowed(committer) || !inText(committerName)) problems.push(`${name}: quien lo guardó`);
    if (!inText(message)) problems.push(`${name}: mensaje`);
  }
  return problems;
}

function review(url, input) {
  // Borrar una rama no sube nada.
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
  console.error(`No se subió nada: no se pudo revisar qué correos salen (${error.message}).`);
  process.exit(1);
}

if (problems.length > 0) {
  const unique = [...new Set(problems)];
  const shown = unique.slice(0, 20).map((p) => `  - ${p}`);
  if (unique.length > 20) shown.push(`  - y ${unique.length - 20} más`);
  console.error(
    [
      "No se subió nada: hay correos que este clon no deja salir (ADR 0277).",
      ...shown,
      "Para verlos: git log --format=fuller <commit>",
      "Si el destino ya tiene esos commits, corre git fetch y vuelve a subir.",
    ].join("\n"),
  );
  process.exit(1);
}
