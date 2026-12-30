// What a version brings, as it goes at the top of its release. It stops if `news.json` does not say it.
//
//   node scripts/print-news.mjs 0.3.0
import { newsOf } from "./news.mjs";

const [version] = process.argv.slice(2);
if (!version) throw new Error("The version is missing");
for (const { title, text } of newsOf(version).en) console.log(`- **${title}:** ${text}`);
