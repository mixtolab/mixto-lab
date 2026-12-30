// Signs for any Mac the app that `build-app.mjs` left, and has Apple check it. It goes apart from building it:
// what is compiled along the way does not get to run with the certificate at hand.
//
//   node scripts/sign-app.mjs     with the variables of `apple.mjs`
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appleAccount, notarize, signApp } from "./apple.mjs";

const account = appleAccount();
if (account === null) throw new Error("The account of Apple is missing: see scripts/apple.mjs");
const app = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  ...["src-tauri", "target", "release", "bundle", "macos", "Mixto Lab.app"],
);
signApp(app, account);
notarize(app, account);
