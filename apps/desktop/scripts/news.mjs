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

/** The versions the team asked to go up by more than one in the last number. */
const ASKED = ["0.4.0"];

/** The versions that skip a number: each one adds one to the last number of the one before it. */
export function skippedIn(all, asked = ASKED) {
  const versions = Object.keys(all);
  return versions.slice(0, -1).filter((version, at) => {
    const [major, minor, last] = versions[at + 1].split(".").map(Number);
    return version !== `${major}.${minor}.${last + 1}` && !asked.includes(version);
  });
}
