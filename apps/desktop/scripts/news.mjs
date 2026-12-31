// What each version brings, as whoever uses the app reads it before restarting: in `news.json`, by version and
// language. It travels in `latest.json` and goes at the top of the release (`print-news.mjs`).
import { readFileSync } from "node:fs";

export const LANGUAGES = ["en", "es"];
/** What fits in the box without wrapping more than once. */
const MOST = { items: 4, title: 24, text: 60 };

/** What a version brings. It fails if something is missing: nobody is asked to restart without saying why. */
export function newsOf(
  version,
  all = JSON.parse(readFileSync(new URL("../news.json", import.meta.url), "utf8")),
) {
  const news = Object.hasOwn(all, version) ? all[version] : undefined;
  if (!news) throw new Error(`news.json does not say what ${version} brings`);
  const [length] = LANGUAGES.map((language) => news[language]?.length ?? 0);
  if (length < 1 || length > MOST.items)
    throw new Error(`${version} needs from 1 to ${MOST.items} news`);
  for (const language of LANGUAGES) {
    if (news[language]?.length !== length)
      throw new Error(`${version} does not say the same in ${language}`);
    for (const { title, text } of news[language]) {
      for (const [name, value] of Object.entries({ title, text })) {
        if (typeof value !== "string" || value.trim() === "" || value.length > MOST[name])
          throw new Error(
            `${version}, ${language}: ${name} needs from 1 to ${MOST[name]} characters`,
          );
      }
    }
  }
  return news;
}

/** The versions that went up by more than one in the last number, and what they ask of whoever has the app. */
const LARGER = { "0.4.0": "nothing: it is from before the rule" };

/**
 * The versions that skip a number. Each one adds one to the last number of the one before it. It may go on to the
 * next middle or first number only if it is in `larger`, with its reason.
 */
export function skippedIn(all, larger = LARGER) {
  const versions = Object.keys(all);
  return versions.slice(0, -1).filter((version, at) => {
    const [first, middle, last] = versions[at + 1].split(".").map(Number);
    if (version === `${first}.${middle}.${last + 1}`) return false;
    const next = [`${first}.${middle + 1}.0`, `${first + 1}.0.0`];
    return !(next.includes(version) && larger[version]?.trim());
  });
}
