import { join } from "node:path";
import { buildSite } from "../src/build-site";
import { ROOT } from "../src/root";

await buildSite(join(ROOT, "apps/site/dist"));
