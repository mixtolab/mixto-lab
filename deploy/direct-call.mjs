// Did Node start with this file, or did someone import it? Scripts use it to run only when
// they are called (ADR 0260). It lives in `deploy/` because the image's scheduler also needs it.
//
// Node resolves the links of the path in `import.meta.url` and not in `process.argv[1]`: compared without
// resolving, a script called through a link (on macOS `/var` is one) does nothing and exits with 0, which
// in a check is a green without having looked.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `url` is the `import.meta.url` of the script that asks. */
export function calledDirectly(url, argv = process.argv) {
  const invoked = argv[1];
  // Without a path (`node -e`) or with an argument that is not a file, it is not this one.
  if (!invoked || !existsSync(invoked)) return false;
  // Both paths resolved: that way it does not matter whether Node resolved the links of `url` or not.
  return realpathSync(invoked) === realpathSync(fileURLToPath(url));
}
