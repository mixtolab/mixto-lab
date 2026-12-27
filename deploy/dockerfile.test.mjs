// Comprobaciones rápidas de `deploy/server/Dockerfile` sin Docker: el armado no puede listar
// los paquetes del workspace uno por uno (sumar un conector no debe tocar el Dockerfile) y tiene
// que descargar las dependencias del lockfile completo antes de instalar en modo desconectado.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, posix } from "node:path";
import { describe, it } from "node:test";
import { parseWorkspaceYaml } from "../scripts/check-supply.mjs";

const DOCKERFILE = join(import.meta.dirname, "server", "Dockerfile");

describe("deploy/server/Dockerfile", () => {
  const text = readFileSync(DOCKERFILE, "utf8");
  const lines = text.split("\n");

  it("no copia los package.json de paquetes o apps uno por uno", () => {
    const listed = lines.filter((line) =>
      /^\s*COPY\s+(?:apps|packages)\/[^\s]+\/package\.json\b/.test(line),
    );
    assert.deepEqual(
      listed,
      [],
      `El Dockerfile no debe listar paquetes del workspace:\n${listed.join("\n")}`,
    );
  });

  it("no repite la revisión de tipos al armar la imagen, y CI sí la corre (ADR 0260)", () => {
    assert.match(text, /MIXTO_BUILD_SKIP_TYPECHECK=1 pnpm --filter @mixto\/web build\b/);
    const root = join(import.meta.dirname, "..");
    assert.match(
      readFileSync(join(root, "apps/web/next.config.ts"), "utf8"),
      /ignoreBuildErrors: process\.env\.MIXTO_BUILD_SKIP_TYPECHECK === "1"/,
    );
    // Lo que la imagen se salta lo tienen que seguir revisando los trabajos «Tipos» y «Build».
    const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
    assert.match(ci, /run: pnpm typecheck$/m);
    assert.match(ci, /run: pnpm build$/m);
    assert.doesNotMatch(ci, /MIXTO_BUILD_SKIP_TYPECHECK/);
  });

  it("el programador lleva en la imagen lo que importa de su carpeta", () => {
    // `ops/scheduler.mjs` corre suelto: un import relativo que no se copie lo tumba al partir.
    const scheduler = readFileSync(join(import.meta.dirname, "scheduler.mjs"), "utf8");
    const importados = [...scheduler.matchAll(/^import .* from "\.\/([^"]+)";$/gm)].map(
      (m) => m[1],
    );
    assert.ok(importados.length > 0);
    for (const archivo of ["scheduler.mjs", ...importados]) {
      const copia = `COPY --from=build --chown=node:node /src/deploy/${archivo} ./ops/${archivo}`;
      assert.ok(lines.includes(copia), `falta \`${copia}\``);
    }
  });

  it("no pide una sintaxis externa que obligue a descargar de un registro al construir", () => {
    assert.doesNotMatch(text, /^#\s*syntax=/m);
  });

  it("descarga el lockfile con pnpm fetch antes de copiar el repo e instala desconectado", () => {
    const fetchLine = lines.findIndex((line) => /^\s*RUN\s+pnpm\s+fetch\b/.test(line));
    const copyAllLine = lines.findIndex((line) => /^\s*COPY\s+\.\s+\.\s*$/.test(line));
    const installLine = lines.findIndex(
      (line) =>
        /^\s*RUN\s+pnpm\s+install\b/.test(line) &&
        /\s--frozen-lockfile\b/.test(line) &&
        /\s--offline\b/.test(line),
    );
    assert.ok(fetchLine >= 0, "falta `RUN pnpm fetch`");
    assert.ok(copyAllLine > fetchLine, "`COPY . .` debe ir después de `RUN pnpm fetch`");
    assert.ok(
      installLine > copyAllLine,
      "`RUN pnpm install --frozen-lockfile --offline` debe ir después de `COPY . .`",
    );
  });

  it("copia cada parche de dependencias antes de `pnpm fetch` y no lo deja fuera de la imagen", () => {
    // `pnpm fetch` lee `patchedDependencies` y busca sus archivos: si no están, sale con
    // ERR_PNPM_PATCH_NOT_FOUND y la imagen no se arma (ADR 0218). Se leen de donde pnpm los
    // lee, así el próximo parche queda cubierto sin tocar esta prueba.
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
    assert.ok(patches.length > 0, "no se encontró ningún parche en patchedDependencies");

    const fetchLine = lines.findIndex((line) => /^\s*RUN\s+pnpm\s+fetch\b/.test(line));
    assert.ok(fetchLine >= 0, "falta `RUN pnpm fetch`");
    // Lo que copian los COPY de la etapa de armado antes de `pnpm fetch`: [origen, destino].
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
      assert.ok(existsSync(join(root, file)), `falta ${file}`);
      const copied = copies.some(([source, target]) => {
        // El archivo mismo a su lugar, o su carpeta a una carpeta del mismo nombre.
        if (source === file) return target === file || target === `${posix.dirname(file)}/`;
        return file.startsWith(`${source}/`) && (target === source || target === `${source}/`);
      });
      assert.ok(
        copied,
        `${file} no se copia antes de \`RUN pnpm fetch\` (\`COPY ${posix.dirname(file)} ./${posix.dirname(file)}\`)`,
      );
      assert.deepEqual(
        ignored.filter((pattern) => matchesGlob(file, pattern)),
        [],
        `.dockerignore deja ${file} fuera de la imagen`,
      );
    }
  });

  it("genera la lista de componentes (SBOM) al construir y la copia a la imagen final", () => {
    const sbomBuildLine = lines.findIndex((line) =>
      /\bpnpm\s+sbom\b.*--out\s+\/src\/sbom\.cdx\.json\b/.test(line),
    );
    const sbomCopyLine = lines.findIndex((line) =>
      /^\s*COPY\s+--from=build\b.*\/src\/sbom\.cdx\.json\s+\.\/sbom\.cdx\.json\b/.test(line),
    );
    assert.ok(sbomBuildLine >= 0, "falta generar `/src/sbom.cdx.json` con `pnpm sbom`");
    assert.ok(
      sbomCopyLine > sbomBuildLine,
      "falta copiar `/src/sbom.cdx.json` a `./sbom.cdx.json` en la etapa final",
    );
  });

  it("la imagen recibe el .pnpmfile.cjs de los conectores y lo que él carga", () => {
    const root = join(import.meta.dirname, "..");
    const ignored = readFileSync(join(root, ".dockerignore"), "utf8").split("\n");
    for (const file of [".pnpmfile.cjs", "scripts/connectors-installed.cjs"]) {
      assert.ok(existsSync(join(root, file)), `falta ${file}`);
      const hit = ignored.filter((line) => line.trim() === file || line.trim() === `/${file}`);
      assert.deepEqual(hit, [], `.dockerignore deja ${file} fuera de la imagen`);
    }
    const copyAllLine = lines.findIndex((line) => /^\s*COPY\s+\.\s+\.\s*$/.test(line));
    const installLine = lines.findIndex((line) => /^\s*RUN\s+pnpm\s+install\b/.test(line));
    assert.ok(copyAllLine >= 0 && installLine > copyAllLine);
  });

  it("la imagen lleva cada letra de la app con su licencia (SIL OFL, ADR 0144)", () => {
    const root = join(import.meta.dirname, "..");
    // La app compila sus letras dentro de `.next/static`, que la imagen copia entero: toda letra
    // de `apps/web/src` viaja en ella.
    const folders = new Set(
      readdirSync(join(root, "apps/web/src"), { recursive: true, encoding: "utf8" })
        .filter((path) => /\.(woff2?|ttf|otf)$/i.test(path))
        .map((path) => posix.join("apps/web/src", dirname(path).replaceAll("\\", "/"))),
    );
    assert.ok(folders.size > 0, "no se encontró ninguna letra en apps/web/src");
    // Solo cuenta lo que se copia en la etapa final: lo de las otras no llega a la imagen.
    const final = lines.slice(lines.findLastIndex((line) => /^\s*FROM\s/.test(line)));
    const ignored = readFileSync(join(root, ".dockerignore"), "utf8")
      .split("\n")
      .map((line) => line.trim().replace(/^\//, ""))
      .filter((line) => line && !line.startsWith("#") && !line.startsWith("!"));
    for (const folder of folders) {
      const license = `${folder}/OFL.txt`;
      assert.ok(existsSync(join(root, license)), `falta ${license}`);
      assert.deepEqual(
        ignored.filter((pattern) => matchesGlob(license, pattern)),
        [],
        `.dockerignore deja ${license} fuera de la imagen`,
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
        `la imagen lleva la letra de ${folder} sin su licencia: falta en la etapa final ` +
          `\`COPY --from=build /src/${license} ${target}\``,
      );
    }
  });
});
