// Quick checks of `deploy/server/Dockerfile` without Docker: the build cannot list
// the workspace packages one by one (adding a connector must not touch the Dockerfile) and has
// to download the dependencies of the whole lockfile before installing in offline mode.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, posix } from "node:path";
import { describe, it } from "node:test";
import { parseWorkspaceYaml } from "../scripts/check-supply.mjs";

const DOCKERFILE = join(import.meta.dirname, "server", "Dockerfile");

describe("deploy/server/Dockerfile", () => {
  const text = readFileSync(DOCKERFILE, "utf8");
  const lines = text.split("\n");

  it("does not copy the package.json of packages or apps one by one", () => {
    const listed = lines.filter((line) =>
      /^\s*COPY\s+(?:apps|packages)\/[^\s]+\/package\.json\b/.test(line),
    );
    assert.deepEqual(
      listed,
      [],
      `The Dockerfile must not list workspace packages:\n${listed.join("\n")}`,
    );
  });

  it("does not repeat the type check when building the image, and CI does run it (ADR 0260)", () => {
    assert.match(text, /MIXTO_BUILD_SKIP_TYPECHECK=1 pnpm --filter @mixto\/web build\b/);
    const root = join(import.meta.dirname, "..");
    assert.match(
      readFileSync(join(root, "apps/web/next.config.ts"), "utf8"),
      /ignoreBuildErrors: process\.env\.MIXTO_BUILD_SKIP_TYPECHECK === "1"/,
    );
    // What the image skips still has to be checked by the «Tipos» and «Build» jobs.
    const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
    assert.match(ci, /run: pnpm typecheck$/m);
    assert.match(ci, /run: pnpm build$/m);
    assert.doesNotMatch(ci, /MIXTO_BUILD_SKIP_TYPECHECK/);
  });

  it("the scheduler carries in the image what it imports from its folder", () => {
    // `ops/scheduler.mjs` runs on its own: a relative import that is not copied brings it down on start.
    const scheduler = readFileSync(join(import.meta.dirname, "scheduler.mjs"), "utf8");
    const imported = [...scheduler.matchAll(/^import .* from "\.\/([^"]+)";$/gm)].map((m) => m[1]);
    assert.ok(imported.length > 0);
    for (const file of ["scheduler.mjs", ...imported]) {
      const copy = `COPY --from=build --chown=node:node /src/deploy/${file} ./ops/${file}`;
      assert.ok(lines.includes(copy), `\`${copy}\` is missing`);
    }
  });

  it("does not ask for an external syntax that forces downloading from a registry when building", () => {
    assert.doesNotMatch(text, /^#\s*syntax=/m);
  });

  it("downloads the lockfile with pnpm fetch before copying the repo and installs offline", () => {
    const fetchLine = lines.findIndex((line) => /^\s*RUN\s+pnpm\s+fetch\b/.test(line));
    const copyAllLine = lines.findIndex((line) => /^\s*COPY\s+\.\s+\.\s*$/.test(line));
    const installLine = lines.findIndex(
      (line) =>
        /^\s*RUN\s+pnpm\s+install\b/.test(line) &&
        /\s--frozen-lockfile\b/.test(line) &&
        /\s--offline\b/.test(line),
    );
    assert.ok(fetchLine >= 0, "`RUN pnpm fetch` is missing");
    assert.ok(copyAllLine > fetchLine, "`COPY . .` must come after `RUN pnpm fetch`");
    assert.ok(
      installLine > copyAllLine,
      "`RUN pnpm install --frozen-lockfile --offline` must come after `COPY . .`",
    );
  });

  it("copies each dependency patch before `pnpm fetch` and does not leave it out of the image", () => {
    // `pnpm fetch` reads `patchedDependencies` and looks for their files: if they are not there, it exits with
    // ERR_PNPM_PATCH_NOT_FOUND and the image is not built (ADR 0218). They are read from where pnpm reads
    // them, so the next patch is covered without touching this test.
    const root = join(import.meta.dirname, "..");
    const { value, errors } = parseWorkspaceYaml(
      readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
    );
    assert.deepEqual(errors, []);
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const patches = [
      ...Object.values(value?.patchedDependencies ?? {}),
      ...Object.values(pkg.pnpm?.patchedDependencies ?? {}),
    ];
    assert.ok(patches.length > 0, "no patch was found in patchedDependencies");

    const fetchLine = lines.findIndex((line) => /^\s*RUN\s+pnpm\s+fetch\b/.test(line));
    assert.ok(fetchLine >= 0, "`RUN pnpm fetch` is missing");
    // What the COPYs of the build stage copy before `pnpm fetch`: [source, target].
    const build = lines.findIndex((line) => /^\s*FROM\s/.test(line));
    const copies = lines
      .slice(build, fetchLine)
      .map((line) => line.trim().split(/\s+/))
      .filter(([command, ...args]) => command === "COPY" && !args.some((a) => a.startsWith("--")))
      .flatMap(([, ...args]) => {
        const target = posix.normalize(args.at(-1) ?? "");
        return args.slice(0, -1).map((source) => [posix.normalize(source), target]);
      });
    const ignored = readFileSync(join(root, ".dockerignore"), "utf8")
      .split("\n")
      .map((line) => line.trim().replace(/^\//, ""))
      .filter((line) => line && !line.startsWith("#") && !line.startsWith("!"));
    for (const patch of patches) {
      const file = posix.normalize(String(patch));
      assert.ok(existsSync(join(root, file)), `${file} is missing`);
      const copied = copies.some(([source, target]) => {
        // The file itself to its place, or its folder to a folder of the same name.
        if (source === file) return target === file || target === `${posix.dirname(file)}/`;
        return file.startsWith(`${source}/`) && (target === source || target === `${source}/`);
      });
      assert.ok(
        copied,
        `${file} is not copied before \`RUN pnpm fetch\` (\`COPY ${posix.dirname(file)} ./${posix.dirname(file)}\`)`,
      );
      assert.deepEqual(
        ignored.filter((pattern) => matchesGlob(file, pattern)),
        [],
        `.dockerignore leaves ${file} out of the image`,
      );
    }
  });

  it("generates the component list (SBOM) on build and copies it to the final image", () => {
    const sbomBuildLine = lines.findIndex((line) =>
      /\bpnpm\s+sbom\b.*--out\s+\/src\/sbom\.cdx\.json\b/.test(line),
    );
    const sbomCopyLine = lines.findIndex((line) =>
      /^\s*COPY\s+--from=build\b.*\/src\/sbom\.cdx\.json\s+\.\/sbom\.cdx\.json\b/.test(line),
    );
    assert.ok(sbomBuildLine >= 0, "generating `/src/sbom.cdx.json` with `pnpm sbom` is missing");
    assert.ok(
      sbomCopyLine > sbomBuildLine,
      "copying `/src/sbom.cdx.json` to `./sbom.cdx.json` in the final stage is missing",
    );
  });

  it("the image receives the connectors' .pnpmfile.cjs and what it loads", () => {
    const root = join(import.meta.dirname, "..");
    const ignored = readFileSync(join(root, ".dockerignore"), "utf8").split("\n");
    for (const file of [".pnpmfile.cjs", "scripts/connectors-installed.cjs"]) {
      assert.ok(existsSync(join(root, file)), `${file} is missing`);
      const hit = ignored.filter((line) => line.trim() === file || line.trim() === `/${file}`);
      assert.deepEqual(hit, [], `.dockerignore leaves ${file} out of the image`);
    }
    const copyAllLine = lines.findIndex((line) => /^\s*COPY\s+\.\s+\.\s*$/.test(line));
    const installLine = lines.findIndex((line) => /^\s*RUN\s+pnpm\s+install\b/.test(line));
    assert.ok(copyAllLine >= 0 && installLine > copyAllLine);
  });

  it("the image carries each of the app's typefaces with its license (SIL OFL, ADR 0144)", () => {
    const root = join(import.meta.dirname, "..");
    // The app compiles its typefaces into `.next/static`, which the image copies whole: every typeface
    // of `apps/web/src` travels in it.
    const folders = new Set(
      readdirSync(join(root, "apps/web/src"), { recursive: true, encoding: "utf8" })
        .filter((path) => /\.(woff2?|ttf|otf)$/i.test(path))
        .map((path) => posix.join("apps/web/src", dirname(path).replaceAll("\\", "/"))),
    );
    assert.ok(folders.size > 0, "no typeface was found in apps/web/src");
    // Only what is copied in the final stage counts: what the others have does not reach the image.
    const final = lines.slice(lines.findLastIndex((line) => /^\s*FROM\s/.test(line)));
    const ignored = readFileSync(join(root, ".dockerignore"), "utf8")
      .split("\n")
      .map((line) => line.trim().replace(/^\//, ""))
      .filter((line) => line && !line.startsWith("#") && !line.startsWith("!"));
    for (const folder of folders) {
      const license = `${folder}/OFL.txt`;
      assert.ok(existsSync(join(root, license)), `${license} is missing`);
      assert.deepEqual(
        ignored.filter((pattern) => matchesGlob(license, pattern)),
        [],
        `.dockerignore leaves ${license} out of the image`,
      );
      const target = `./licenses/fonts/${posix.basename(folder)}/OFL.txt`;
      const copied = final.some((line) => {
        const [command, ...args] = line.trim().split(/\s+/);
        const paths = args.filter((arg) => !arg.startsWith("--"));
        return (
          command === "COPY" &&
          args.includes("--from=build") &&
          paths.join(" ") === `/src/${license} ${target}`
        );
      });
      assert.ok(
        copied,
        `the image carries the typeface of ${folder} without its license: missing in the final stage ` +
          `\`COPY --from=build /src/${license} ${target}\``,
      );
    }
  });
});
