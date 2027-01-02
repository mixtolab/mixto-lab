/**
 * Asks the published site for each page, as a browser does, and compares it with the one this code
 * writes. The host can add things on its own, and it only does so for whoever says it is a browser:
 * `curl` does not see them.
 */
import { pages, SITE } from "../src/pages";

const BROWSER = {
  accept: "text/html,application/xhtml+xml",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
};
/** The marks the host reads and takes away. */
const plain = (html: string) => html.replaceAll(/<!--\/?email_off-->/g, "").trim();

const results = await Promise.all(
  pages().map(async ({ path, html }) => {
    const missing = path === "404.html";
    const address = `${SITE}${missing ? "/an-address-that-does-not-exist" : path.replace("index.html", "")}`;
    const answer = await fetch(address, { headers: BROWSER, signal: AbortSignal.timeout(20_000) });
    const same = plain(await answer.text()) === plain(html);
    const right = answer.status === (missing ? 404 : 200);
    console.log(`${same && right ? "ok  " : "FAIL"} ${answer.status} ${address}`);
    if (!same) console.log("     it is not the page this code writes");
    return same && right;
  }),
);
if (results.includes(false)) process.exitCode = 1;
